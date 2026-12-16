import { useEffect, useRef, useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { ACCOUNT_FIELD_LIMITS, type AccountProfile, type TeamAccount } from '../../../../shared/accounts';
import { isAdministrator, type AccountRole } from '../../../../shared/permissions';
import { createAccount, updateAccount, updateOwnProfile, accountContext, type OperationError, type TemporaryOutcome } from '../../../features/accounts/accountOperations';
import { changeOwnPassword } from '../../../features/accounts/ownPassword';
import {
  ACCOUNT_FIELD_LABELS, ROLE_DESCRIPTIONS, accountDraft, customPermissionsText, draftChanges, passwordProblem, permissionChanges, permissionMatrix, permissionsDraft, permissionsOverrides,
  permissionsProblem, rebaseDraft, rebasePermissions, rolesFor, supportsModulePermissions, validateAccountDraft, withRole,
  type AccountDraft, type AccountField as Field, type PasswordField, type PasswordForm,
} from '../../../features/accounts/teamAccounts';
import type { TrackWork, Work } from '../../../features/accounts/useWorkGuard';
import { roleLabel } from '../accountLabels';
import { AccountDialog, AccountField, focusField } from './AccountDialog';
import { AccountPermissionsMatrix } from './AccountPermissionsMatrix';

export interface FormDialogProps {
  onClose: () => void;
  returnFocus: () => HTMLElement | null;
  /** Hay algo escrito: salir pregunta. */
  onDirty: (dirty: boolean) => void;
  /** Envía: mientras dura no se cierra ni se sale sin su resultado. */
  track: TrackWork;
  /** Motivo por el que ahora no se puede enviar (sin conexión, sesión expirada, permisos por comprobar); lo escrito se conserva. */
  blocked: string | null;
  /** Repite la comprobación de la que depende `blocked`. */
  onRetry?: () => void;
}
const INPUTS: Record<Field, { type: string; autoComplete: string }> = {
  name: { type: 'text', autoComplete: 'off' }, email: { type: 'email', autoComplete: 'off' }, phone: { type: 'tel', autoComplete: 'off' }, jobTitle: { type: 'text', autoComplete: 'off' },
};

function useForm({ dirty, onDirty, track }: { dirty: boolean; onDirty: (dirty: boolean) => void; track: TrackWork }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => { onDirty(dirty || busy); }, [dirty, busy]);
  useEffect(() => () => onDirty(false), []);
  /** Envía y deja el formulario ocupado hasta su resultado. Con otro envío en marcha no sale nada. */
  const send = async (work: Work) => {
    setBusy(true);
    if (await track(work) || !mounted.current) return;
    setBusy(false);
    setError('Hay otro cambio en marcha. Espera a que termine y vuelve a intentarlo.');
  };
  return { busy, setBusy, error, setError, mounted, send };
}
const FormNote = ({ error, blocked, onRetry }: { error: string; blocked: string | null; onRetry?: () => void }) => (
  <>
    {error && <p className="cb-message cb-message-error" role="alert">{error}</p>}
    {blocked && <p className="cb-message" role="status">{blocked}{onRetry && <> <button type="button" className="cb-link" onClick={onRetry}>Reintentar</button></>}</p>}
  </>
);
const Footer = ({ onClose, busy, disabled, label, busyLabel }: { onClose: () => void; busy: boolean; disabled: boolean; label: string; busyLabel: string }) => (
  <>
    <button type="button" disabled={busy} onClick={onClose}>Cancelar</button>
    <button type="submit" className="cc-primary" disabled={busy || disabled}>{busy ? busyLabel : label}</button>
  </>
);
const overlapText = (who: string, overlapping: Field[]) =>
  `${who} Lo que escribiste sigue aquí, sin guardar.${overlapping.length ? ` También cambió: ${overlapping.map((field) => ACCOUNT_FIELD_LABELS[field]).join(', ')}.` : ''} Revísalo y vuelve a guardar.`;

const EMPTY: AccountDraft = { name: '', email: '', phone: '', jobTitle: '' };
const NEW_ROLE: AccountRole = 'EDITOR';

/**
 * Crear cuenta: la API genera la contraseña temporal, que se enseña a continuación. Con una API que aplica permisos por
 * módulo (`modulePermissions`) se puede elegir el rol Catálogo y ajustar la matriz antes de crearla.
 */
export function CreateAccountDialog({ onResult, onError, modulePermissions, ...props }: FormDialogProps & {
  onResult: (outcome: Extract<TemporaryOutcome, { status: 'temporary' }>) => void; onError: (error: OperationError) => void; modulePermissions: boolean;
}) {
  const [draft, setDraft] = useState(EMPTY);
  const [access, setAccess] = useState(() => permissionsDraft({ role: NEW_ROLE }));
  const { role } = access;
  const custom = modulePermissions && !!permissionMatrix(access)?.some((row) => row.custom);
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const form = useForm({ dirty: Object.values(draft).some((value) => !!value.trim()) || role !== NEW_ROLE || custom, onDirty: props.onDirty, track: props.track });
  const fail = (found: Partial<Record<Field, string>>) => { setErrors(found); const first = (['name', 'email', 'jobTitle', 'phone'] as const).find((field) => found[field]); if (first) focusField(`ac-new-${first}`); };
  const submit = async () => {
    const context = accountContext();
    if (form.busy || props.blocked || !context) return;
    const found = validateAccountDraft(draft);
    const problem = modulePermissions ? permissionsProblem(access) : null;
    form.setError(problem ?? '');
    fail(found);
    if (Object.keys(found).length || problem) return;
    await form.send(async () => {
      const outcome = await createAccount(context, { ...draft, role, ...(modulePermissions ? { permissionOverrides: permissionsOverrides(access) } : {}) });
      if (!form.mounted.current || outcome.status === 'conflict') return null;
      form.setBusy(false);
      if (outcome.status === 'temporary') { onResult(outcome); return null; }
      onError(outcome);
      if (outcome.field) fail({ [outcome.field]: outcome.message });
      else form.setError(outcome.message);
      return outcome.message;
    });
  };
  const input = (field: Field, optional = false) => (
    <AccountField id={`ac-new-${field}`} label={ACCOUNT_FIELD_LABELS[field]} optional={optional} error={errors[field]}>
      {(control) => <input {...control} {...INPUTS[field]} data-autofocus={field === 'name' ? '' : undefined} required={!optional} maxLength={ACCOUNT_FIELD_LIMITS[field]} readOnly={form.busy} value={draft[field]}
        onChange={(event) => { const { value } = event.target; setDraft((current) => ({ ...current, [field]: value })); setErrors((current) => ({ ...current, [field]: undefined })); }} />}
    </AccountField>
  );
  return (
    <AccountDialog title="Crear cuenta" onClose={props.onClose} busy={form.busy} onSubmit={() => void submit()} returnFocus={props.returnFocus}
      footer={<Footer onClose={props.onClose} busy={form.busy} disabled={!!props.blocked} label="Crear cuenta" busyLabel="Creando…" />}>
      {input('name')}
      {input('email')}
      <AccountField id="ac-new-role" label="Rol" hint={ROLE_DESCRIPTIONS[role]}>
        {(control) => <select {...control} value={role} disabled={form.busy} onChange={(event) => setAccess(withRole(access, event.target.value as AccountRole))}>{rolesFor(modulePermissions).map((item) => <option key={item} value={item}>{roleLabel(item)}</option>)}</select>}
      </AccountField>
      {modulePermissions && (
        <details className="ac-perms-more" open={custom || undefined}>
          <summary>Permisos por módulo<span>{isAdministrator(access) ? 'Todo' : custom ? 'Personalizados' : `Los del rol ${roleLabel(role)}`}</span></summary>
          <AccountPermissionsMatrix draft={access} onChange={setAccess} disabled={form.busy} idPrefix="ac-new-perm" />
        </details>
      )}
      <div className="ac-pair">{input('jobTitle', true)}{input('phone', true)}</div>
      <p className="cb-message">Al crearla verás una contraseña temporal para entregársela.</p>
      <FormNote error={form.error} blocked={props.blocked} onRetry={props.onRetry} />
    </AccountDialog>
  );
}

/** Corrige los datos de otra cuenta (todos) o los propios (teléfono y cargo), con CAS. */
export function EditAccountDialog<T extends TeamAccount | AccountProfile>({ account, own, onSaved, onUpdated, onError, ...props }: FormDialogProps & {
  account: T; own: boolean; onSaved: (account: T) => void;
  /** El servidor tiene una versión más nueva: la fila se pone al día mientras se revisa lo escrito. */
  onUpdated: (account: T) => void; onError: (error: OperationError) => void;
}) {
  const [{ base, draft }, setForm] = useState({ base: account, draft: accountDraft(account) });
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const changes = draftChanges(base, draft);
  const dirty = Object.keys(changes).length > 0;
  const form = useForm({ dirty, onDirty: props.onDirty, track: props.track });
  const fields: Field[] = own ? ['jobTitle', 'phone'] : ['name', 'email', 'jobTitle', 'phone'];
  const fail = (found: Partial<Record<Field, string>>) => { setErrors(found); const first = fields.find((field) => found[field]); if (first) focusField(`ac-edit-${first}`); };
  const submit = async () => {
    const context = accountContext();
    if (form.busy || props.blocked || !context) return;
    if (!dirty) return props.onClose();
    const found = validateAccountDraft(draft);
    // Un nombre o correo antiguo que no cumple las reglas no impide corregir lo demás.
    for (const field of Object.keys(found) as Field[]) if (!(field in changes)) delete found[field];
    form.setError('');
    fail(found);
    if (Object.keys(found).length) return;
    await form.send(async () => {
      const outcome = own ? await updateOwnProfile(context, base as AccountProfile, changes) : await updateAccount(context, base as TeamAccount, changes);
      if (!form.mounted.current) return null;
      form.setBusy(false);
      if (outcome.status === 'done') { onSaved(outcome.account as T); return null; }
      if (outcome.status === 'conflict') {
        const rebased = rebaseDraft(base, outcome.account, draft);
        const message = overlapText(own ? 'Tu cuenta cambió en otro lugar.' : 'Otra persona cambió esta cuenta.', rebased.overlapping);
        setForm({ base: outcome.account as T, draft: rebased.draft });
        onUpdated(outcome.account as T);
        form.setError(message);
        return message;
      }
      onError(outcome);
      if (outcome.field) fail({ [outcome.field]: outcome.message });
      else form.setError(outcome.message);
      return outcome.message;
    });
  };
  const input = (field: Field) => (
    <AccountField key={field} id={`ac-edit-${field}`} label={ACCOUNT_FIELD_LABELS[field]} optional={field === 'phone' || field === 'jobTitle'} error={errors[field]}>
      {(control) => <input {...control} {...INPUTS[field]} autoComplete={own && field === 'phone' ? 'tel' : own && field === 'jobTitle' ? 'organization-title' : 'off'} data-autofocus={field === fields[0] ? '' : undefined}
        maxLength={ACCOUNT_FIELD_LIMITS[field]} readOnly={form.busy} value={draft[field]}
        onChange={(event) => { const { value } = event.target; setForm((current) => ({ ...current, draft: { ...current.draft, [field]: value } })); setErrors((current) => ({ ...current, [field]: undefined })); }} />}
    </AccountField>
  );
  return (
    <AccountDialog title={own ? 'Editar mis datos' : `Editar datos de ${account.name}`} onClose={props.onClose} busy={form.busy} onSubmit={() => void submit()} returnFocus={props.returnFocus}
      footer={<Footer onClose={props.onClose} busy={form.busy} disabled={!!props.blocked || !dirty} label="Guardar" busyLabel="Guardando…" />}>
      {!own && <>{input('name')}{input('email')}</>}
      <div className="ac-pair">{input('jobTitle')}{input('phone')}</div>
      <FormNote error={form.error} blocked={props.blocked} onRetry={props.onRetry} />
    </AccountDialog>
  );
}

/** «Rol y permisos»: el rol y, con una API que los aplica, la matriz por módulo, con CAS. */
export function ChangeRoleDialog({ account, onSaved, onUpdated, onError, ...props }: FormDialogProps & {
  account: TeamAccount; onSaved: (account: TeamAccount) => void; onUpdated: (account: TeamAccount) => void; onError: (error: OperationError) => void;
}) {
  const [{ base, draft }, setForm] = useState(() => ({ base: account, draft: permissionsDraft(account) }));
  const setDraft = (next: typeof draft) => setForm((current) => ({ ...current, draft: next }));
  const modulePermissions = supportsModulePermissions([base]);
  const changes = permissionChanges(base, draft);
  const dirty = Object.keys(changes).length > 0;
  const form = useForm({ dirty, onDirty: props.onDirty, track: props.track });
  const submit = async () => {
    const context = accountContext();
    if (form.busy || props.blocked || !context || !dirty) return;
    const problem = permissionsProblem(draft);
    form.setError(problem ?? '');
    if (problem) return;
    await form.send(async () => {
      const outcome = await updateAccount(context, base, changes);
      if (!form.mounted.current) return null;
      form.setBusy(false);
      if (outcome.status === 'done') { onSaved(outcome.account); return null; }
      let message = outcome.status === 'error' ? outcome.message : '';
      if (outcome.status === 'conflict') {
        const latest = outcome.account;
        setForm({ base: latest, draft: rebasePermissions(base, latest, draft).draft });
        onUpdated(latest);
        message = `Otra persona cambió esta cuenta: ahora es ${roleLabel(latest.role)}${customPermissionsText(latest) ? ', con permisos personalizados' : ''}. Lo que elegiste sigue aquí, sin guardar. Revísalo y vuelve a guardar.`;
      } else if (outcome.status === 'error') onError(outcome);
      form.setError(message);
      return message;
    });
  };
  return (
    <AccountDialog title={`Rol y permisos de ${account.name}`} onClose={props.onClose} busy={form.busy} onSubmit={() => void submit()} returnFocus={props.returnFocus}
      footer={<Footer onClose={props.onClose} busy={form.busy} disabled={!!props.blocked || !dirty} label="Guardar" busyLabel="Guardando…" />}>
      <fieldset className="ac-roles" disabled={form.busy}>
        <legend className="ac-perms-title">Rol</legend>
        {rolesFor(modulePermissions).map((item) => (
          <label key={item} className="ac-role">
            <input type="radio" name="ac-role" value={item} checked={draft.role === item} data-autofocus={item === account.role ? '' : undefined} onChange={() => setDraft(item === base.role ? permissionsDraft(base) : withRole(draft, item))} />
            <span><strong>{roleLabel(item)}{item === base.role && <small> · actual</small>}</strong><small>{ROLE_DESCRIPTIONS[item]}</small></span>
          </label>
        ))}
      </fieldset>
      {modulePermissions
        ? <AccountPermissionsMatrix draft={draft} onChange={setDraft} disabled={form.busy} idPrefix="ac-perm" />
        : <p className="cb-message">Este servidor todavía no admite permisos por módulo: la cuenta usa los de su rol.</p>}
      <FormNote error={form.error} blocked={props.blocked} onRetry={props.onRetry} />
    </AccountDialog>
  );
}

const PASSWORD_LABELS: Record<PasswordField, string> = { current: 'Contraseña actual', next: 'Contraseña nueva', repeat: 'Repite la contraseña nueva' };

export function ChangePasswordDialog({ email, onSaved, ...props }: FormDialogProps & { email: string; onSaved: () => void }) {
  const [values, setValues] = useState<PasswordForm>({ current: '', next: '', repeat: '' });
  const [problem, setProblem] = useState<{ field: PasswordField; message: string } | null>(null);
  const [visible, setVisible] = useState(false);
  const form = useForm({ dirty: Object.values(values).some(Boolean), onDirty: props.onDirty, track: props.track });
  const fail = (found: { field: PasswordField; message: string }) => { setProblem(found); focusField(`ac-password-${found.field}`); };
  const submit = async () => {
    if (form.busy || props.blocked) return;
    form.setError('');
    setProblem(null);
    const found = passwordProblem(values);
    if (found) return fail(found);
    await form.send(async () => {
      const outcome = await changeOwnPassword(values.current, values.next);
      if (!form.mounted.current) return null;
      form.setBusy(false);
      if (outcome.success) { onSaved(); return null; }
      if (outcome.field) fail({ field: outcome.field, message: outcome.message });
      else form.setError(outcome.message);
      return outcome.message;
    });
  };
  return (
    <AccountDialog title="Cambiar mi contraseña" onClose={props.onClose} busy={form.busy} onSubmit={() => void submit()} returnFocus={props.returnFocus}
      footer={<Footer onClose={props.onClose} busy={form.busy} disabled={!!props.blocked} label="Cambiar contraseña" busyLabel="Cambiando…" />}>
      {/* Para que el gestor de contraseñas del navegador sepa de qué cuenta es. */}
      <input type="email" name="username" autoComplete="username" value={email} readOnly hidden />
      {(['current', 'next', 'repeat'] as const).map((field) => (
        <AccountField key={field} id={`ac-password-${field}`} label={PASSWORD_LABELS[field]} error={problem?.field === field ? problem.message : undefined} hint={field === 'next' ? 'Al menos 8 caracteres.' : undefined}>
          {(control) => <input {...control} type={visible ? 'text' : 'password'} autoComplete={field === 'current' ? 'current-password' : 'new-password'} data-autofocus={field === 'current' ? '' : undefined} readOnly={form.busy} value={values[field]}
            onChange={(event) => { const { value } = event.target; setValues((current) => ({ ...current, [field]: value })); setProblem((current) => (current?.field === field ? null : current)); }} />}
        </AccountField>
      ))}
      <button type="button" className="cb-link ac-reveal" aria-pressed={visible} onClick={() => setVisible(!visible)}>{visible ? <EyeOff size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />}{visible ? 'Ocultar contraseñas' : 'Mostrar contraseñas'}</button>
      <p className="cb-message">Se cerrará tu sesión en los demás equipos y los agentes de IA conectados con tu cuenta.</p>
      <FormNote error={form.error} blocked={props.blocked} onRetry={props.onRetry} />
    </AccountDialog>
  );
}
