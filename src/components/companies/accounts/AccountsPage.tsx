import { useCallback, useEffect, useRef, useState } from 'react';
import { Clock, CloudOff, Ellipsis, KeyRound, CirclePause, Plus, Search } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import type { AccountProfile, TeamAccount, TeamAccountStatus } from '../../../../shared/accounts';
import { isAdministrator, type AccountRole } from '../../../../shared/permissions';
import { accountContext, operationError, removeAccess, resetAccountPassword, updateAccount, type OperationError, type Outcome, type TemporaryOutcome } from '../../../features/accounts/accountOperations';
import {
  ACCOUNT_STATUSES, NO_FILTERS, ROLE_DESCRIPTIONS, accountActions, accountStatusLabel, createListOrder, customPermissionsText, filterAccounts, lastAccessText, mergeAccounts, rolesFor,
  supportsModulePermissions, teamSummary, type AccountAction, type AccountFilters,
} from '../../../features/accounts/teamAccounts';
import { useWorkGuard } from '../../../features/accounts/useWorkGuard';
import { restrictionText } from '../../../features/session/cloudAccess';
import { consultantIdentity, currentKnownAccount } from '../../../features/session/knownAccount';
import { useCloudAccess } from '../../../features/session/useCloudAccess';
import { useShellMode } from '../../../features/shell/useShellMode';
import { confirmLeave, type RegisterLeaveGuard } from '../../../features/shell/viewLeaveGuard';
import { TeamAccountsService } from '../../../services/teamAccountsService';
import { useSimulationStore } from '../../../store/useSimulationStore';
import { draftOwnerKey } from '../../../utils/draftOwnerKey';
import { confirmAction, confirmQueue, type ConfirmOptions } from '../../common/confirmAction';
import { InfoTip } from '../../simulator/params/ui/InfoTip';
import { BLOCKED_LABEL, initials, roleLabel } from '../accountLabels';
import { AccountActionsMenu } from './AccountActionsMenu';
import { ChangePasswordDialog, ChangeRoleDialog, CreateAccountDialog, EditAccountDialog } from './AccountFormDialogs';
import { AccountRoleSummary } from './AccountPermissionsMatrix';
import { MyAccountCard } from './MyAccountCard';
import { TemporaryPasswordDialog } from './TemporaryPasswordDialog';
import './accounts.css';

type OpenDialog =
  | { kind: 'create' | 'profile' | 'password' }
  | { kind: 'edit' | 'role'; account: TeamAccount }
  | { kind: 'temporary'; account: TeamAccount; password: string; created: boolean };

/** La última lista que respondió el servidor, solo en memoria: cambiar de pestaña sin conexión no vacía la página. */
let lastLoaded: { owner: string; accounts: TeamAccount[] } | null = null;

const rolesText = (roles: readonly AccountRole[]) => [
  ...roles.map((role) => `${roleLabel(role)}: ${ROLE_DESCRIPTIONS[role]}`),
  ...(roles.includes('CATALOGO') ? ['«Personalizado»: un administrador ajustó sus permisos por módulo en «Rol y permisos».'] : []),
].join('\n');
const SELF_TEXT = 'Tus datos se editan en «Mi cuenta». Tu rol y tu acceso solo los cambia otro administrador: siempre queda al menos uno activo.';
const Tip = ({ text, label, below }: { text: string; label: string; below?: boolean }) => <span className="cb-tip"><InfoTip text={text} label={label} side={below ? 'below-start' : undefined} /></span>;

function Status({ status }: { status: TeamAccountStatus }) {
  const icon = status === 'active' ? <span className="ac-dot" aria-hidden="true" />
    : status === 'suspended' ? <CirclePause size={14} aria-hidden="true" /> : status === 'pending_first_access' ? <Clock size={14} aria-hidden="true" /> : <KeyRound size={14} aria-hidden="true" />;
  return <span className="ac-status" data-status={status}>{icon}{accountStatusLabel(status)}</span>;
}

/** Formularios que solo un ADMIN puede tener abiertos. La contraseña temporal no: ya es de quien la obtuvo. */
const isTeamForm = (dialog: OpenDialog | null) => dialog?.kind === 'create' || dialog?.kind === 'edit' || dialog?.kind === 'role';

/** Segunda página de «Empresa»: «Cuentas del equipo» (ADMIN, con «Mi cuenta» arriba) o solo «Mi cuenta» (los demás). */
export function AccountsPage({ registerLeaveGuard }: { registerLeaveGuard: RegisterLeaveGuard }) {
  const store = useSimulationStore(useShallow((s) => ({
    syncSettings: s.syncSettings, workspaceScope: s.workspaceScope, requestSignIn: s.requestSignIn, openUpdateModal: s.openUpdateModal, requestSignOut: s.requestSignOut,
    applyAccountProfile: s.applyAccountProfile, knownAccount: s.knownAccount, localUserProfile: s.localUserProfile, validateSession: s.validateSession,
  })));
  const user = store.syncSettings.currentUser;
  const admin = !!user && isAdministrator(user);
  const access = useCloudAccess();
  const mobile = useShellMode() === 'mobile';
  const owner = draftOwnerKey(store.workspaceScope, store.syncSettings);
  const [list, setList] = useState<TeamAccount[] | null>(() => (lastLoaded?.owner === owner ? lastLoaded.accounts : null));
  const [order] = useState(createListOrder);
  // La ficha propia vive en el store (`knownAccount`): es la misma con o sin conexión.
  const mine = currentKnownAccount(store);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<OperationError | null>(null);
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null);
  const [filters, setFilters] = useState<AccountFilters>(NO_FILTERS);
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  /** El diálogo abierto ahora mismo, sin esperar al repintado: dos pulsaciones seguidas no abren uno sobre otro. */
  const shown = useRef<OpenDialog | null>(null);
  const show = (next: OpenDialog | null) => { shown.current = next; setDialog(next); };
  const [dirty, setDirty] = useState(false);
  const [menu, setMenu] = useState<{ account: TeamAccount; anchor: HTMLElement } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  /** Tras un 403 administrativo, la gestión espera a saber si la cuenta sigue siendo ADMIN. */
  const [permission, setPermission] = useState<'checking' | 'unknown' | null>(null);
  const checking = useRef<Promise<void> | null>(null);
  /** La última vez que se pintó era ADMIN: al perderlo, ninguna respuesta atrasada vuelve a traer la lista. */
  const wasAdmin = useRef(admin);
  const mounted = useRef(true);
  const opener = useRef<HTMLElement | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const noticeRef = useRef<HTMLParagraphElement>(null);

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => { if (list && admin) lastLoaded = { owner, accounts: list }; }, [list, owner, admin]);
  // Con el resultado ya pintado: si su cambio quitó lo que tenía el foco (una fila que el filtro ya no incluye), pasa aquí.
  useEffect(() => {
    if (!notice) return;
    noticeRef.current?.scrollIntoView?.({ block: 'nearest' });
    if (document.activeElement === document.body) noticeRef.current?.focus({ preventScroll: true });
  }, [notice]);

  const mergeAll = (accounts: TeamAccount[]) => {
    if (wasAdmin.current) setList((current) => mergeAccounts(current ?? [], accounts));
    const own = accounts.find((account) => account.id === user?.id);
    if (own) store.applyAccountProfile(own);
  };
  /** Resultado de un cambio: una lista que se pidió antes puede no traerlo. */
  const mergeOne = (account: TeamAccount) => {
    order.changed();
    setList((accounts) => {
      if (!accounts) return accounts;
      return accounts.some((item) => item.id === account.id) ? mergeAccounts(accounts, accounts.map((item) => (item.id === account.id ? account : item))) : [...accounts, account];
    });
  };
  /** La ficha propia: para un ADMIN también es su fila, que comparte versión. */
  const mergeMine = (profile: AccountProfile) => {
    order.changed();
    store.applyAccountProfile(profile);
    setList((current) => current?.map((account) => (account.id === profile.id && profile.version > account.version ? { ...account, ...profile } : account)) ?? null);
  };
  /** 403 en una operación de ADMIN: el rol pudo cambiar. Hasta saberlo, la gestión queda bloqueada. */
  const checkPermissions = (): Promise<void> => {
    setMenu(null);
    setPermission('checking');
    checking.current ??= store.validateSession().catch(() => ({ valid: false })).then(({ valid }) => {
      checking.current = null;
      if (mounted.current) setPermission(valid ? null : 'unknown');
    });
    return checking.current;
  };
  const load = useCallback(async (): Promise<void> => {
    const context = accountContext();
    if (!context) return;
    const ticket = order.begin();
    setLoading(true);
    const result = admin ? await TeamAccountsService.list(context.serverUrl, context.token) : await TeamAccountsService.profile(context.serverUrl, context.token);
    const turn = order.check(ticket);
    if (!mounted.current || turn === 'superseded') return;
    if (turn === 'repeat') return load();
    setLoading(false);
    if (!result.ok && result.status === 403 && admin) void checkPermissions();
    if (!result.ok) return setLoadError(operationError(result, admin ? 'consultar las cuentas' : 'consultar tu cuenta'));
    setLoadError(null);
    if ('accounts' in result) mergeAll(result.accounts);
    else store.applyAccountProfile(result.profile);
  }, [admin]);
  // Al abrir la página y al recuperar la sesión o la conexión.
  useEffect(() => {
    if (!access.ok) return;
    if (permission === 'unknown') void checkPermissions();
    void load();
  }, [access.ok, load]);

  // Lo que se perdería al salir: una contraseña temporal sin cerrar o un formulario con cambios. Un envío en marcha se espera.
  const question = dialog?.kind === 'temporary' ? { title: 'Salir sin la contraseña', message: 'La contraseña temporal no volverá a mostrarse. ¿Salir de todos modos?', confirmLabel: 'Salir', tone: 'danger' as const }
    : !dirty ? null
      : {
        title: 'Descartar cambios', confirmLabel: 'Descartar', tone: 'danger' as const,
        message: dialog?.kind === 'create' ? 'Lo escrito en «Crear cuenta», en «Cuentas del equipo», se perderá. ¿Descartarlo?' : `Hay cambios sin guardar en «${admin ? 'Cuentas del equipo' : 'Mi cuenta'}». ¿Descartarlos?`,
      };
  const { working, isBusy, track } = useWorkGuard(registerLeaveGuard, question);

  // Pregunta abierta sobre otra cuenta («Suspender», «Restablecer»…): se retira si el rol cambia mientras espera.
  const asking = useRef<ConfirmOptions | null>(null);
  const canManage = useRef(false);
  canManage.current = admin && !permission;
  useEffect(() => {
    if (admin) { wasAdmin.current = true; return; }
    lastLoaded = null;
    setList(null);
    setMenu(null);
    setPermission(null);
    const lost = wasAdmin.current;
    wasAdmin.current = false;
    if (asking.current && confirmQueue.current() === asking.current) confirmQueue.resolve(false);
    if (!lost || !user) return;
    setNotice({ text: `Un administrador cambió tu rol: ahora eres ${roleLabel(user.role)}. Ya no puedes gestionar las cuentas del equipo.`, error: false });
  }, [admin]);
  // Un envío en marcha se espera: su respuesta puede traer una contraseña temporal.
  const retired = !admin && !working && isTeamForm(dialog);
  useEffect(() => { if (retired) { setDirty(false); show(null); } }, [retired]);

  if (!user) return (
    <>
      <h1>Mi cuenta</h1>
      <div className="cb-card"><div className="cb-status"><span>Sin sesión iniciada.</span><button type="button" className="cb-link" onClick={store.requestSignIn}>Iniciar sesión</button></div></div>
    </>
  );

  const accounts = list ?? [];
  const modulePermissions = supportsModulePermissions(accounts);
  const roles = rolesFor(modulePermissions);
  const blocked = access.ok ? null : restrictionText(access.reason, admin ? 'cambiar las cuentas' : 'cambiar tu cuenta').message;
  const locked = permission === null ? null : permission === 'checking' ? 'Comprobando tus permisos…' : 'No se pudieron comprobar tus permisos; lo escrito se conserva.';
  /** Ni con un envío en marcha ni sobre una contraseña temporal sin entregar: su resultado no puede perderse. */
  const open = (next: OpenDialog, from: HTMLElement | null) => {
    if (isBusy() || shown.current || (isTeamForm(next) && !canManage.current)) return;
    opener.current = from;
    setNotice(null);
    show(next);
  };
  const close = () => { setDirty(false); show(null); };
  const ask = async (options: ConfirmOptions) => {
    asking.current = options;
    const answer = await confirmAction(options);
    asking.current = null;
    return answer;
  };
  const requestClose = async () => { if (!working && (!question || await (isTeamForm(dialog) ? ask : confirmAction)(question))) close(); };
  const returnFocus = () => (opener.current?.isConnected ? opener.current : heading.current);
  const absorb = (error: OperationError) => {
    if (error.accounts) { order.changed(); mergeAll(error.accounts); }
    if (error.forbidden) void checkPermissions();
  };
  const saved = (text: string) => { close(); setNotice({ text, error: false }); };
  const form = { onClose: () => void requestClose(), returnFocus, onDirty: setDirty, track, blocked };
  const teamForm = { ...form, blocked: blocked ?? locked, onRetry: !blocked && permission === 'unknown' ? () => void checkPermissions() : undefined, onError: absorb };

  /** Acción directa sobre una fila (sin formulario): la fila queda ocupada y el resultado se anuncia arriba. */
  const run = (account: TeamAccount, operation: (context: NonNullable<ReturnType<typeof accountContext>>) => Promise<TemporaryOutcome | Outcome<TeamAccount>>, done: string) => track(async () => {
    const context = accountContext();
    if (!context || !canManage.current || shown.current) {
      // Cambió algo mientras la pregunta esperaba; al perder el rol ya lo dice su propio aviso.
      if (wasAdmin.current) setNotice({ text: `No se aplicó el cambio en la cuenta de ${account.name}. Cuando vuelvas a poder gestionar el equipo, repite la acción.`, error: true });
      return null;
    }
    const from = document.activeElement as HTMLElement | null;
    setBusyId(account.id);
    setNotice(null);
    const outcome = await operation(context);
    if (!mounted.current) return null;
    setBusyId(null);
    const failure = outcome.status === 'error' ? outcome.message
      : outcome.status === 'conflict' ? `Otra persona cambió la cuenta de ${outcome.account.name}. Ya ves sus datos actuales: revísalos y repite la acción.` : null;
    if (outcome.status === 'error') absorb(outcome);
    else mergeOne(outcome.account);
    if (outcome.status === 'temporary') {
      opener.current = from;
      show({ kind: 'temporary', account: outcome.account, password: outcome.temporaryPassword, created: false });
    } else setNotice({ text: failure ?? done, error: !!failure && !(outcome.status === 'error' && outcome.session) });
    return failure;
  });
  const act = async (action: AccountAction, account: TeamAccount, from: HTMLElement) => {
    const { name } = account;
    const firstName = name.split(/\s+/)[0];
    if (action === 'edit' || action === 'role') return open({ kind: action, account }, from);
    if (action === 'reset') {
      const ok = await ask({
        title: 'Restablecer contraseña', confirmLabel: 'Restablecer contraseña',
        message: `Verás una contraseña temporal para ${name} una sola vez. La que usa ahora dejará de servir, se cerrarán sus sesiones y sus agentes de IA, y al entrar tendrá que crear otra.`,
      });
      if (ok) await run(account, (context) => resetAccountPassword(context, account), '');
    } else if (action === 'reactivate') await run(account, (context) => updateAccount(context, account, { isActive: true }), `La cuenta de ${name} está activa de nuevo. Tendrá que iniciar sesión.`);
    else {
      const remove = action === 'remove';
      const ok = await ask({
        title: remove ? 'Quitar acceso' : 'Suspender cuenta', confirmLabel: remove ? 'Quitar acceso' : 'Suspender', tone: 'danger',
        message: `${name} no podrá entrar y se cerrarán sus sesiones y sus agentes de IA. Sus propuestas se quedan en Electsun. ${remove ? 'La cuenta seguirá en la lista como suspendida, por si hay que reactivarla.' : 'Puedes reactivar la cuenta cuando quieras.'}`,
      });
      if (ok) await run(account, (context) => (remove ? removeAccess(context, account) : updateAccount(context, account, { isActive: false })), remove ? `${firstName} ya no tiene acceso. Su cuenta queda suspendida.` : `La cuenta de ${name} está suspendida.`);
    }
  };
  // Como en Ajustes: primero lo que esté a medias aquí y después los cambios sin sincronizar (`SignOutDialog`).
  const signOut = async () => { if (await confirmLeave()) store.requestSignOut(); };

  const resolve = access.ok ? null : access.reason === 'client_outdated' ? { label: 'Buscar actualización', run: store.openUpdateModal }
    : access.reason === 'reauth_required' || access.reason === 'signed_out' ? { label: 'Iniciar sesión', run: store.requestSignIn } : null;
  const loaded = admin ? !!list : !!mine;
  const statusLine = (
    <div className="cb-status" role="status">
      {admin && loaded && <span className="ac-summary">{teamSummary(accounts)}</span>}
      {!access.ok && (
        <>
          <CloudOff size={14} aria-hidden="true" />
          <span className="cb-blocked">{BLOCKED_LABEL[access.reason]}</span>
          <span>· solo lectura</span>
          <Tip below label="Por qué no se puede editar" text={blocked!} />
          {resolve && <button type="button" className="cb-link" onClick={resolve.run}>{resolve.label}</button>}
        </>
      )}
      {access.ok && permission === 'checking' && <span>Comprobando tus permisos…</span>}
      {access.ok && permission === 'unknown' && (
        <>
          <span className="cb-blocked">No se pudieron comprobar tus permisos</span>
          <Tip below label="Por qué no se puede gestionar el equipo" text="El servidor rechazó una operación de administrador: puede que tu rol haya cambiado. La gestión del equipo espera a comprobarlo." />
          <button type="button" className="cb-link" onClick={() => void checkPermissions()}>Reintentar</button>
        </>
      )}
      {access.ok && !permission && loadError && <><span className="cb-message-error">{loadError.message}</span><button type="button" className="cb-link" disabled={loading} onClick={() => void load()}>{loading ? 'Consultando…' : 'Reintentar'}</button></>}
      {access.ok && !loadError && !loaded && <span>Cargando…</span>}
    </div>
  );
  const messages = (
    <div aria-live="polite">
      {notice && <p ref={noticeRef} tabIndex={-1} className={notice.error ? 'cb-message cb-message-error' : 'cb-message'} role={notice.error ? 'alert' : undefined}>{notice.text}</p>}
    </div>
  );
  // Detrás de un formulario no hace falta atenuar nada: el diálogo ya tapa la página.
  const idleWait = working && !dialog;
  const myCard = (title?: React.ReactNode) => (
    <MyAccountCard identity={consultantIdentity(store)} known={!!mine} heading={title} locked={!access.ok} busy={idleWait}
      onEdit={(from) => open({ kind: 'profile' }, from)} onPassword={(from) => open({ kind: 'password' }, from)} onSignOut={() => void signOut()} />
  );
  const dialogs = dialog && !retired && (
    dialog.kind === 'create' ? (
      <CreateAccountDialog {...teamForm} modulePermissions={modulePermissions} onResult={(outcome) => {
        setDirty(false);
        mergeOne(outcome.account);
        show({ kind: 'temporary', account: outcome.account, password: outcome.temporaryPassword, created: true });
      }} />
    ) : dialog.kind === 'temporary' ? (
      <TemporaryPasswordDialog account={dialog.account} password={dialog.password} created={dialog.created} onClose={close} returnFocus={returnFocus} />
    ) : dialog.kind === 'edit' ? (
      <EditAccountDialog {...teamForm} account={dialog.account} own={false} onSaved={(account) => { mergeOne(account); saved(`Datos de ${account.name} guardados.`); }} onUpdated={mergeOne} />
    ) : dialog.kind === 'role' ? (
      <ChangeRoleDialog {...teamForm} account={dialog.account} onUpdated={mergeOne} onSaved={(account) => {
        mergeOne(account);
        const custom = customPermissionsText(account) ? ', con permisos personalizados' : '';
        saved(account.role !== dialog.account.role ? `${account.name} ahora es ${roleLabel(account.role)}${custom}.` : `Permisos de ${account.name} guardados${custom ? '' : ': los de su rol'}.`);
      }} />
    ) : dialog.kind === 'profile' ? (
      mine && <EditAccountDialog<AccountProfile> {...form} account={mine} own onSaved={(profile) => { mergeMine(profile); saved('Tus datos se guardaron.'); }} onUpdated={mergeMine} onError={() => undefined} />
    ) : <ChangePasswordDialog {...form} email={user.email} onSaved={() => { saved('Tu contraseña cambió. Esta sesión sigue abierta; las de otros equipos se cerraron.'); if (admin) void load(); }} />
  );

  // Los diálogos van primeros en las dos páginas: perder el rol con uno abierto no lo remonta.
  if (!admin) return (
    <>
      {dialogs}
      <div className="cb-title">
        <div>
          <div className="cb-heading">
            <h1 ref={heading} tabIndex={-1}>Mi cuenta</h1>
            <Tip below label="Quién cambia mis datos" text="Tu nombre, tu correo y tu rol los cambia un administrador." />
          </div>
          {statusLine}
          {messages}
        </div>
      </div>
      {myCard()}
    </>
  );

  const rows = filterAccounts(accounts, filters);
  const filtered = filters.query.trim() !== '' || !!filters.role || !!filters.status;
  const person = (account: TeamAccount) => (
    <div className="ac-person">
      <span className="cb-avatar ac-avatar" data-self={account.id === user.id ? '' : undefined} aria-hidden="true">{initials(account.name)}</span>
      <div><strong>{account.name}{account.id === user.id && <span className="ac-self"> (tú)</span>}</strong><span>{account.email}</span></div>
    </div>
  );
  const actionsOf = (account: TeamAccount) => {
    if (account.id === user.id) return <Tip label="Cómo se cambia tu cuenta" text={SELF_TEXT} />;
    const expanded = menu?.account.id === account.id;
    return (
      <button type="button" className="ac-icon-button ac-more" aria-label={`Acciones para ${account.name}`} aria-haspopup="menu" aria-expanded={expanded} aria-controls={expanded ? 'ac-menu' : undefined} aria-busy={busyId === account.id || undefined}
        disabled={!access.ok} aria-disabled={idleWait || !!permission || undefined}
        onClick={(event) => { if (!working && !permission) setMenu(expanded ? null : { account, anchor: event.currentTarget }); }}><Ellipsis size={16} aria-hidden="true" /></button>
    );
  };
  const empty = !loaded ? (access.ok && !loadError ? 'Cargando cuentas…' : 'La lista del equipo no está disponible ahora.') : filtered ? 'Ninguna cuenta coincide con la búsqueda.' : 'Todavía no hay cuentas.';
  return (
    <>
      {dialogs}
      <div className="cb-title">
        <div><h1>Cuentas del equipo</h1>{statusLine}{messages}</div>
        <button type="button" className="cc-primary ac-create" disabled={!access.ok || !loaded} aria-disabled={idleWait || !!permission || undefined} onClick={(event) => open({ kind: 'create' }, event.currentTarget)}><Plus size={16} aria-hidden="true" />Crear cuenta</button>
      </div>
      {myCard(<h2>Mi cuenta</h2>)}
      <section className="ac-team" aria-labelledby="ac-team">
        <div className="ac-team-head">
          <h2 id="ac-team" ref={heading} tabIndex={-1}>Equipo</h2>
          <div className="ac-filters" role="search">
            <div className="ac-search">
              <label className="sr-only" htmlFor="ac-search">Buscar cuenta</label>
              <Search size={16} aria-hidden="true" />
              <input id="ac-search" type="search" placeholder="Buscar por nombre o correo" value={filters.query} onChange={(event) => setFilters({ ...filters, query: event.target.value })} />
            </div>
            <select aria-label="Filtrar por rol" value={filters.role} onChange={(event) => setFilters({ ...filters, role: event.target.value as AccountRole | '' })}>
              <option value="">Todos los roles</option>
              {roles.map((role) => <option key={role} value={role}>{roleLabel(role)}</option>)}
            </select>
            <select aria-label="Filtrar por estado" value={filters.status} onChange={(event) => setFilters({ ...filters, status: event.target.value as TeamAccountStatus | '' })}>
              <option value="">Todos los estados</option>
              {ACCOUNT_STATUSES.map((status) => <option key={status} value={status}>{accountStatusLabel(status)}</option>)}
            </select>
          </div>
        </div>
        <p className="sr-only" role="status">{filtered ? `${rows.length} de ${accounts.length} cuentas` : ''}</p>
        {!rows.length ? (
          <div className="ac-empty">{empty}{loaded && filtered && <button type="button" className="cb-link" onClick={() => setFilters(NO_FILTERS)}>Quitar filtros</button>}</div>
        ) : mobile ? (
          <ul className="ac-cards" aria-label="Cuentas del equipo">
            {rows.map((account) => (
              <li key={account.id} data-status={account.status}>
                {person(account)}
                {actionsOf(account)}
                <dl>
                  <div><dt>Rol</dt><dd><AccountRoleSummary account={account} /></dd></div>
                  <div><dt>Estado</dt><dd><Status status={account.status} /></dd></div>
                  <div><dt>Último acceso</dt><dd>{lastAccessText(account)}</dd></div>
                </dl>
              </li>
            ))}
          </ul>
        ) : (
          <div className="ac-table">
            <table>
              <thead>
                <tr>
                  <th scope="col">Persona</th>
                  <th scope="col"><span className="ac-th">Rol<Tip label="Qué puede hacer cada rol" text={rolesText(roles)} /></span></th>
                  <th scope="col">Estado</th>
                  <th scope="col">Último acceso</th>
                  <th scope="col"><span className="sr-only">Acciones</span></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((account) => (
                  <tr key={account.id} data-status={account.status}>
                    <th scope="row">{person(account)}</th>
                    <td><AccountRoleSummary account={account} /></td>
                    <td><Status status={account.status} /></td>
                    <td>{lastAccessText(account)}</td>
                    <td className="ac-actions">{actionsOf(account)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {menu && <AccountActionsMenu account={menu.account} actions={accountActions(menu.account, user.id)} anchor={menu.anchor} onClose={() => setMenu(null)} onSelect={(action) => void act(action, menu.account, menu.anchor)} />}
    </>
  );
}
