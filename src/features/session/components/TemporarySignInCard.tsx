import React, { useEffect, useId, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useSimulationStore } from '../../../store/useSimulationStore';
import { SIGN_IN_OFFLINE_TEXT, TEMPORARY_SIGN_IN_WHY_TEXT } from '../passwordChange';
import { AccountEmail, GateCard, HiddenAccount, NotYouFooter, OfflineAlert, PasswordToggle, SubmitButton, errorText, inputClass, labelClass, useOnline, type GateCardProps } from './gateUi';

/**
 * La credencial murió con la contraseña temporal sin cambiar: hay que volver a entrar con ESTA cuenta y después cambiarla.
 * No se puede seguir sin conexión. Otra persona entra tras «Cerrar sesión», que antes pregunta por lo pendiente.
 */
export const TemporarySignInCard: React.FC<GateCardProps> = (card) => {
  const { user, loginUser, requestSignOut } = useSimulationStore(useShallow((s) => ({ user: s.syncSettings.currentUser, loginUser: s.loginUser, requestSignOut: s.requestSignOut })));
  const id = useId();
  const online = useOnline();
  const [password, setPassword] = useState('');
  const [shown, setShown] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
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

  return (
    <GateCard {...card} screen="temporary_sign_in" stage="temporary_sign_in" compact logoOnly title="Vuelve a iniciar sesión" tip={{ label: 'Por qué debo hacerlo', text: TEMPORARY_SIGN_IN_WHY_TEXT }}
      lead="La sesión terminó antes de que crearas tu contraseña. Entra de nuevo para continuar." detail={<AccountEmail>{email}</AccountEmail>}>
      <form onSubmit={submit} noValidate className="m-0 flex flex-col gap-4">
        <HiddenAccount email={email} />
        <div className="flex flex-col gap-2">
          <label className={labelClass} htmlFor={`${id}-password`}>Contraseña</label>
          <div className="relative">
            <input ref={input} id={`${id}-password`} type={shown ? 'text' : 'password'} autoComplete="current-password" value={password} onChange={(event) => { setPassword(event.target.value); setError(null); }} aria-invalid={!!error || undefined} aria-describedby={error ? `${id}-error` : undefined} className={`${inputClass} min-h-[48px] pr-12`} />
            <PasswordToggle shown={shown} onToggle={() => setShown((value) => !value)} />
          </div>
          {error && <p id={`${id}-error`} role="alert" className={errorText}>{error}</p>}
        </div>
        <SubmitButton pending={pending} disabled={!online || !password}>Entrar</SubmitButton>
        {!online && <OfflineAlert>{SIGN_IN_OFFLINE_TEXT}</OfflineAlert>}
      </form>
      <NotYouFooter name={user?.name} onSignOut={requestSignOut} />
    </GateCard>
  );
};
