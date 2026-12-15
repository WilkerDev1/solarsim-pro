import React, { useEffect, useId, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { Check, Circle } from 'lucide-react';
import { useSimulationStore } from '../../../store/useSimulationStore';
import { PASSWORD_OFFLINE_TEXT, PASSWORD_WHY_TEXT, passwordChangeError, passwordRules, validateNewPassword, type PasswordField } from '../passwordChange';
import { AccountEmail, GateCard, HiddenAccount, NotYouFooter, OfflineAlert, PasswordToggle, SubmitButton, errorText, inputClass, labelClass, mutedText, useOnline, type GateCardProps } from './gateUi';

const okText = 'text-[#067451] dark:text-[#6be0b5]';

const Rule: React.FC<{ met: boolean; children: React.ReactNode }> = ({ met, children }) => (
  <li className="flex items-center gap-1.5">
    {met
      ? <Check className={`h-3.5 w-3.5 shrink-0 ${okText}`} strokeWidth={2.4} role="img" aria-label="Cumple" />
      : <Circle className="h-3.5 w-3.5 shrink-0 p-0.5" strokeWidth={2.4} role="img" aria-label="Pendiente" />}
    {children}
  </li>
);

/**
 * «Crea tu nueva contraseña»: la cuenta entró con una temporal y la API no deja hacer nada más hasta cambiarla. La temporal
 * recién tecleada no se vuelve a pedir; tras recargar, o si un administrador la restableció con la app abierta, sí.
 */
export const PasswordChangeCard: React.FC<GateCardProps> = (card) => {
  const { user, known, changePassword, matches, requestSignOut } = useSimulationStore(useShallow((s) => ({
    user: s.syncSettings.currentUser, known: s.temporaryPasswordKnown, changePassword: s.changePassword, matches: s.matchesTemporaryPassword, requestSignOut: s.requestSignOut,
  })));
  const id = useId();
  const online = useOnline();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [shown, setShown] = useState(false);
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<{ field: PasswordField | 'form'; message: string } | null>(null);
  const fields = { current: useRef<HTMLInputElement>(null), next: useRef<HTMLInputElement>(null), repeat: useRef<HTMLInputElement>(null) };
  // Tras pintar: el campo de la temporal puede aparecer con el propio error.
  useEffect(() => {
    if (problem && problem.field !== 'form') fields[problem.field].current?.focus();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [problem]);

  const isCurrent = (value: string) => (known ? matches(value) : !!current && value === current);
  const rules = passwordRules(next, isCurrent);
  const matching = !!repeat && repeat === next;
  const edit = (field: PasswordField, set: (value: string) => void) => (event: React.ChangeEvent<HTMLInputElement>) => {
    set(event.target.value);
    if (problem && (problem.field === field || problem.field === 'form')) setProblem(null);
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (pending || !online) return;
    const invalid = validateNewPassword({ next, repeat, ...(known ? {} : { current }), isCurrent });
    setProblem(invalid);
    if (invalid) return;
    setPending(true);
    const result = await changePassword(next, known ? undefined : current);
    // Con éxito la puerta sigue sola: primera configuración o la app.
    if (result.success) return;
    setPending(false);
    setProblem(passwordChangeError(result));
  };

  const errorFor = (field: PasswordField) => (problem?.field === field ? <p id={`${id}-${field}-error`} role="alert" className={errorText}>{problem.message}</p> : null);
  const describedBy = (field: PasswordField, extra?: string) => [problem?.field === field ? `${id}-${field}-error` : '', extra ?? ''].filter(Boolean).join(' ') || undefined;
  const type = shown ? 'text' : 'password';

  return (
    <GateCard {...card} screen="password_change" stage="password_change" compact logoOnly title="Crea tu nueva contraseña" tip={{ label: 'Por qué debo cambiarla', text: PASSWORD_WHY_TEXT }}
      lead={known ? 'Entraste con una contraseña temporal. Elige una propia para continuar.' : 'Tu contraseña es temporal. Escríbela y elige una propia para continuar.'} detail={<AccountEmail>{user?.email}</AccountEmail>}>
      <form onSubmit={submit} noValidate className="m-0 flex flex-col gap-4">
        <HiddenAccount email={user?.email ?? ''} />
        {!known && (
          <div className="flex flex-col gap-2">
            <label className={labelClass} htmlFor={`${id}-current`}>Contraseña temporal</label>
            <input ref={fields.current} id={`${id}-current`} type={type} autoComplete="current-password" value={current} onChange={edit('current', setCurrent)} aria-invalid={problem?.field === 'current' || undefined} aria-describedby={describedBy('current')} className={`${inputClass} min-h-[48px]`} />
            {errorFor('current')}
          </div>
        )}
        <div className="flex flex-col gap-2">
          <label className={labelClass} htmlFor={`${id}-next`}>Nueva contraseña</label>
          <div className="relative">
            <input ref={fields.next} id={`${id}-next`} type={type} autoComplete="new-password" value={next} onChange={edit('next', setNext)} aria-invalid={problem?.field === 'next' || undefined} aria-describedby={describedBy('next', `${id}-rules`)} className={`${inputClass} min-h-[48px] pr-12`} />
            <PasswordToggle shown={shown} onToggle={() => setShown((value) => !value)} />
          </div>
          {errorFor('next')}
          <ul id={`${id}-rules`} className={`m-0 flex list-none flex-col gap-1 p-0 text-xs ${mutedText}`}>
            <Rule met={rules.length}>Al menos 8 caracteres</Rule>
            <Rule met={rules.different}>Distinta de la contraseña temporal</Rule>
          </ul>
        </div>
        <div className="flex flex-col gap-2">
          <label className={labelClass} htmlFor={`${id}-repeat`}>Repite la contraseña</label>
          <input ref={fields.repeat} id={`${id}-repeat`} type={type} autoComplete="new-password" value={repeat} onChange={edit('repeat', setRepeat)} aria-invalid={problem?.field === 'repeat' || undefined} aria-describedby={describedBy('repeat', matching ? `${id}-match` : undefined)} className={`${inputClass} min-h-[48px]`} />
          {errorFor('repeat')}
          {matching && (
            <span id={`${id}-match`} className={`flex items-center gap-1.5 text-xs ${okText}`}>
              <Check className="h-3.5 w-3.5" strokeWidth={2.4} aria-hidden="true" />Las contraseñas coinciden
            </span>
          )}
        </div>
        {problem?.field === 'form' && <p role="alert" className={errorText}>{problem.message}</p>}
        <SubmitButton pending={pending} disabled={!online}>Guardar y continuar</SubmitButton>
        {!online && <OfflineAlert>{PASSWORD_OFFLINE_TEXT}</OfflineAlert>}
      </form>
      <NotYouFooter name={user?.name} onSignOut={requestSignOut} />
    </GateCard>
  );
};
