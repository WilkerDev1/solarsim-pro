import React, { useEffect, useId, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { KeyRound, Loader2 } from 'lucide-react';
import { useSimulationStore } from '../../../store/useSimulationStore';
import { reauthText, sessionStatus } from '../cloudAccess';
import { passwordChangePending } from '../accessGate';

/**
 * «Tu sesión expiró por seguridad» (acción requerida). Montado una vez en App; se abre solo una vez por sesión expirada
 * (`ensureReauthPrompt`), otra al volver la conexión si se descartó sin red, y lo reabren el indicador de la barra y las acciones bloqueadas (`requestSignIn`).
 * Un <dialog> nativo modal queda en la capa superior, también sobre Ajustes.
 */
export const ReauthDialog: React.FC = () => {
  const { open, code, status, held, user, serverUrl, ensureReauthPrompt, dismissReauthPrompt, loginUser, requestSignOut } = useSimulationStore(useShallow((s) => ({
    open: s.reauthPrompt.open,
    code: s.reauthPrompt.code,
    status: sessionStatus(s.syncSettings),
    held: passwordChangePending(s.syncSettings),
    user: s.syncSettings.currentUser,
    serverUrl: s.syncSettings.serverUrl,
    ensureReauthPrompt: s.ensureReauthPrompt,
    dismissReauthPrompt: s.dismissReauthPrompt,
    loginUser: s.loginUser,
    requestSignOut: s.requestSignOut,
  })));
  const dialog = useRef<HTMLDialogElement>(null);
  const password = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const detailId = useId();
  const [value, setValue] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Al arrancar con una sesión que ya había expirado (y al cambiar de estado), avisa una vez.
  useEffect(() => { ensureReauthPrompt(); }, [status, ensureReauthPrompt]);
  useEffect(() => {
    const reconnected = () => ensureReauthPrompt({ reconnected: true });
    window.addEventListener('online', reconnected);
    return () => window.removeEventListener('online', reconnected);
  }, [ensureReauthPrompt]);

  // Con la contraseña temporal sin cambiar la puerta está delante y pide ella el inicio de sesión: aquí se podría seguir sin conexión.
  const visible = open && !held && status === 'reauth_required' && !!user;
  useEffect(() => {
    const element = dialog.current;
    if (!visible || !element) return;
    if (!element.open) element.showModal?.();
    password.current?.focus();
    return () => { if (element.open) element.close(); };
  }, [visible]);
  // Solo al abrir o cerrar: `loginUser` cambia `sessionGeneration` antes de responder y no debe vaciar el formulario.
  useEffect(() => { setValue(''); setError(null); setPending(false); }, [visible]);

  if (!visible) return null;
  const text = reauthText(code);
  const continueOffline = () => { if (dialog.current?.open) dialog.current.close(); dismissReauthPrompt(); };
  // Otra cuenta entra por la puerta; con cambios sin sincronizar, antes pregunta qué hacer con ellos.
  const useOtherAccount = () => { continueOffline(); requestSignOut(); };
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!value || pending) return;
    setPending(true);
    setError(null);
    const result = await loginUser(user.email, value);
    // Al tener éxito el store cierra el diálogo y lo desmonta.
    if (!result.success) {
      setPending(false);
      setError(result.error || 'No se pudo iniciar sesión.');
    }
  };

  return (
    <dialog
      ref={dialog}
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={detailId}
      data-testid="reauth-dialog"
      onCancel={(event) => { event.preventDefault(); continueOffline(); }}
      className="mobile-dialog w-[calc(100%-2rem)] max-w-md rounded-xl border border-[#dce2e8] bg-white p-6 text-[#182230] shadow-2xl backdrop:bg-black/50 dark:border-[#363b43] dark:bg-[#1c1f23] dark:text-[#f1f3f5]"
    >
      <div className="flex items-start gap-3">
        <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-amber-100 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300" aria-hidden="true">
          <KeyRound className="h-4 w-4" />
        </span>
        <div className="min-w-0">
          <h2 id={titleId} className="text-base font-semibold">{text.title}</h2>
          <p id={detailId} className="mt-1.5 text-sm text-[#536174] dark:text-[#abb4c0]">{text.detail}</p>
        </div>
      </div>
      <form onSubmit={submit} className="mt-5 flex flex-col gap-2">
        <label className="text-xs font-medium text-[#536174] dark:text-[#abb4c0]" htmlFor={`${titleId}-password`}>
          Contraseña de <span className="font-semibold text-[#182230] dark:text-[#f1f3f5]">{user.email}</span>
        </label>
        <input
          ref={password}
          id={`${titleId}-password`}
          type="password"
          autoComplete="current-password"
          value={value}
          onChange={(event) => setValue(event.target.value)}
          aria-invalid={!!error || undefined}
          className="mobile-touch w-full rounded-lg border border-[#dce2e8] bg-white px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#087b58] dark:border-[#363b43] dark:bg-[#141619] dark:focus-visible:ring-[#6be0b5]"
        />
        {error && <p role="alert" className="m-0 text-xs text-[#c93545] dark:text-[#ff9aaa]">{error}</p>}
        <p className="m-0 truncate text-[11px] text-[#8792a2] dark:text-[#7d8693]" title={serverUrl}>
          {user.organizationName || 'Tu organización'} · {serverUrl.replace(/^https?:\/\//, '')}
        </p>
        <div className="mobile-actions mt-4 flex flex-wrap items-center justify-between gap-3">
          <button type="button" onClick={useOtherAccount} className="text-xs font-medium text-[#536174] underline-offset-2 hover:underline dark:text-[#abb4c0]">
            Usar otra cuenta
          </button>
          <div className="mobile-actions flex gap-3">
            <button
              type="button"
              onClick={continueOffline}
              className="rounded-lg border border-[#dce2e8] bg-white px-[13px] py-[9px] text-sm font-medium text-[#182230] hover:bg-[#f6f8fa] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#087b58] dark:border-[#363b43] dark:bg-[#1c1f23] dark:text-[#f1f3f5] dark:hover:bg-[#141619] dark:focus-visible:ring-[#6be0b5]"
            >
              Continuar sin conexión
            </button>
            <button
              type="submit"
              disabled={!value || pending}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#087b58] px-[13px] py-[9px] text-sm font-medium text-white hover:bg-[#066344] disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#087b58] focus-visible:ring-offset-2 dark:focus-visible:ring-[#6be0b5] dark:focus-visible:ring-offset-[#1c1f23]"
            >
              {pending && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
              {text.actionLabel}
            </button>
          </div>
        </div>
      </form>
    </dialog>
  );
};
