import React, { useEffect, useId, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { Loader2, Wifi } from 'lucide-react';
import { useSimulationStore } from '../../../store/useSimulationStore';
import { InfoTip } from '../../../components/simulator/params/ui/InfoTip';
import { TEMPORARY_SIGN_IN_OFFLINE_TEXT, TEMPORARY_SIGN_IN_WHY_TEXT } from '../passwordChange';
import { Brand, PasswordToggle, cardClass, inputClass, labelClass, mutedText, primaryClass, titleClass, useFocusOnChange, useOnline } from './gateUi';

/**
 * La credencial murió con la contraseña temporal sin cambiar: hay que volver a entrar con ESTA cuenta y después cambiarla.
 * No se puede seguir sin conexión. Otra persona entra tras «Cerrar sesión», que antes pregunta por lo pendiente.
 */
export const TemporarySignInCard: React.FC<{ isDark: boolean; staging: boolean; focusOnMount?: boolean }> = ({ isDark, staging, focusOnMount = false }) => {
  const { user, loginUser, requestSignOut } = useSimulationStore(useShallow((s) => ({ user: s.syncSettings.currentUser, loginUser: s.loginUser, requestSignOut: s.requestSignOut })));
  const id = useId();
  const online = useOnline();
  const [password, setPassword] = useState('');
  const [shown, setShown] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useFocusOnChange(titleRef, 'temporary_sign_in', focusOnMount);
  useEffect(() => { if (error) input.current?.focus(); }, [error]);

  const email = user?.email ?? '';
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (pending || !online || !password) return;
    setPending(true);
    setError(null);
    const result = await loginUser(email, password);
    // Con éxito la puerta pasa sola al cambio de contraseña (o se retira si ya la cambió en otro equipo).
    if (result.success) return;
    setPending(false);
    setError(result.error || 'No se pudo iniciar sesión.');
  };

  const firstName = user?.name?.trim().split(/\s+/)[0];
  return (
    <main aria-labelledby={`${id}-title`} data-testid="access-gate" data-stage="temporary_sign_in" className={`${cardClass} flex flex-col gap-6`}>
      <Brand isDark={isDark} staging={staging} compact logoOnly />
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center gap-1.5">
          <h1 id={`${id}-title`} ref={titleRef} tabIndex={-1} className={titleClass}>Vuelve a iniciar sesión</h1>
          <InfoTip label="Por qué debo hacerlo" text={TEMPORARY_SIGN_IN_WHY_TEXT} />
        </div>
        <p className={`m-0 text-sm leading-relaxed ${mutedText}`}>La sesión terminó antes de que crearas tu contraseña. Entra de nuevo para continuar.</p>
        <p className="m-0 mt-1 break-all text-[13px]">{email}</p>
      </div>
      <form onSubmit={submit} noValidate className="m-0 flex flex-col gap-4">
        <input type="text" name="username" autoComplete="username" value={email} readOnly tabIndex={-1} aria-hidden="true" className="sr-only" />
        <div className="flex flex-col gap-2">
          <label className={labelClass} htmlFor={`${id}-password`}>Contraseña</label>
          <div className="relative">
            <input ref={input} id={`${id}-password`} type={shown ? 'text' : 'password'} autoComplete="current-password" value={password} onChange={(event) => { setPassword(event.target.value); setError(null); }} aria-invalid={!!error || undefined} aria-describedby={error ? `${id}-error` : undefined} className={`${inputClass} min-h-[48px] pr-12`} />
            <PasswordToggle shown={shown} onToggle={() => setShown((value) => !value)} />
          </div>
          {error && <p id={`${id}-error`} role="alert" className="m-0 text-[13px] text-[#b42335] dark:text-[#ff9aaa]">{error}</p>}
        </div>
        <button type="submit" disabled={pending || !online || !password} className={primaryClass}>
          {pending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
          Entrar
        </button>
        {!online && (
          <p role="alert" className="m-0 flex items-center gap-1.5 text-xs font-medium text-[#b42335] dark:text-[#ff9aaa]">
            <Wifi className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />{TEMPORARY_SIGN_IN_OFFLINE_TEXT}
          </p>
        )}
      </form>
      <div className="flex items-center justify-between gap-3 border-t border-[#e6eaef] pt-4 dark:border-[#2c3138]">
        <span className={`text-xs ${mutedText}`}>{firstName ? `¿No eres ${firstName}?` : '¿No es tu cuenta?'}</span>
        <button type="button" onClick={requestSignOut} className="inline-flex min-h-[44px] items-center rounded text-[13px] font-medium text-[#067451] underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#087b58] sm:min-h-0 dark:text-[#6be0b5]">Cerrar sesión</button>
      </div>
    </main>
  );
};
