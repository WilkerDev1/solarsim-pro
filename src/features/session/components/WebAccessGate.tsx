import React, { useId, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { Loader2 } from 'lucide-react';
import { useSimulationStore } from '../../../store/useSimulationStore';
import { getRuntimeConfig, isPublicRegistrationAllowedInRuntime } from '../../../platform/runtime';
import { WEB_REGISTER_NOTICE } from '../webAccessGate';
import { useShellMode } from '../../shell/useShellMode';
import { useBrowserThemeColor } from '../../shell/useBrowserThemeColor';

type Mode = 'login' | 'register';

const inputClass =
  'w-full rounded-lg border border-[#dce2e8] bg-white px-3 py-2.5 text-base text-[#182230] sm:text-sm placeholder:text-[#8792a2] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#087b58] dark:border-[#363b43] dark:bg-[#141619] dark:text-[#f1f3f5] dark:placeholder:text-[#7d8693] dark:focus-visible:ring-[#6be0b5]';
const labelClass = 'text-xs font-medium text-[#536174] dark:text-[#abb4c0]';
const primaryClass =
  'inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#087b58] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#066344] disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#087b58] focus-visible:ring-offset-2 dark:focus-visible:ring-[#6be0b5] dark:focus-visible:ring-offset-[#1c1f23]';
const linkClass = 'font-medium text-[#087b58] underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#087b58] rounded dark:text-[#6be0b5] dark:focus-visible:ring-[#6be0b5]';

/**
 * Puerta de SolarSim Web: se entra con una cuenta existente (`loginUser`, misma organización, roles y proyectos
 * sincronizados; nada local se asigna a la organización). La monta `PlatformShell` solo cuando
 * `shouldShowWebAccessGate` (web, sin usuario, fuera de las páginas de QA). En PC es una tarjeta centrada de ~420 px;
 * en el móvil ocupa toda la pantalla (`100dvh`) respetando las zonas seguras.
 */
export const WebAccessGate: React.FC = () => {
  const { loginUser, registerUser, serverUrl, isDark } = useSimulationStore(useShallow((s) => ({
    loginUser: s.loginUser,
    registerUser: s.registerUser,
    serverUrl: s.syncSettings.serverUrl,
    isDark: s.sidebarTheme === 'dark',
  })));
  const id = useId();
  const [mode, setMode] = useState<Mode>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [organizationName, setOrganizationName] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const registrationAllowed = isPublicRegistrationAllowedInRuntime();
  const staging = getRuntimeConfig().environment === 'staging';

  useBrowserThemeColor(useShellMode(), isDark);

  const switchMode = (next: Mode) => {
    setMode(next);
    setError(null);
    setPassword('');
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (pending) return;
    if (mode === 'register' && password.length < 8) {
      setError('La contraseña debe tener al menos 8 caracteres.');
      return;
    }
    setPending(true);
    setError(null);
    const result = mode === 'login'
      ? await loginUser(email.trim(), password)
      : await registerUser(name.trim(), email.trim(), password, organizationName.trim() || undefined);
    // Con éxito hay usuario y PlatformShell desmonta la puerta.
    if (!result.success) {
      setPending(false);
      setError(result.error || (mode === 'login' ? 'No se pudo iniciar sesión.' : 'No se pudo crear la cuenta.'));
    }
  };

  const titleId = `${id}-title`;
  const errorId = `${id}-error`;
  const describedBy = error ? errorId : undefined;

  return (
    <div className={isDark ? 'dark' : undefined}>
      <div
        className="flex h-[100dvh] w-full flex-col overflow-y-auto bg-[var(--ms-bg)] text-[#182230] sm:items-center sm:justify-center lg:bg-[#f4f6fa] dark:text-[#f1f3f5] lg:dark:bg-[#10141d]"
        style={{
          paddingTop: 'env(safe-area-inset-top)',
          paddingBottom: 'env(safe-area-inset-bottom)',
          paddingLeft: 'env(safe-area-inset-left)',
          paddingRight: 'env(safe-area-inset-right)',
        }}
      >
        <main
          aria-labelledby={titleId}
          data-testid="web-access-gate"
          className="w-full flex-1 px-5 py-8 sm:max-w-[420px] sm:flex-none sm:rounded-xl sm:border sm:border-[#dce2e8] sm:bg-white sm:p-8 sm:shadow-xl sm:dark:border-[#363b43] sm:dark:bg-[#1c1f23]"
        >
          <div className="flex items-center gap-3">
            <img src="/favicon.png" alt="" className="h-10 w-10 shrink-0" />
            <div className="min-w-0">
              <p className="m-0 text-sm font-semibold">SolarSim Pro</p>
              {staging && (
                <p className="m-0 mt-0.5 inline-block rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-semibold text-amber-900 dark:bg-amber-950/70 dark:text-amber-200">
                  Entorno de pruebas
                </p>
              )}
            </div>
          </div>

          <h1 id={titleId} className="mt-6 text-xl font-semibold tracking-tight">
            {mode === 'login' ? 'Inicia sesión' : 'Crea una organización'}
          </h1>
          <p className="mt-1.5 text-sm text-[#536174] dark:text-[#abb4c0]">
            {mode === 'login'
              ? 'Usa tu cuenta de SolarSim: verás los proyectos, el catálogo y la configuración de tu organización con tus permisos.'
              : WEB_REGISTER_NOTICE}
          </p>

          <form onSubmit={submit} className="mt-6 flex flex-col gap-4">
            {mode === 'register' && (
              <>
                <div className="flex flex-col gap-1.5">
                  <label className={labelClass} htmlFor={`${id}-name`}>Tu nombre</label>
                  <input id={`${id}-name`} required autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} aria-describedby={describedBy} className={inputClass} />
                </div>
                <div className="flex flex-col gap-1.5">
                  <label className={labelClass} htmlFor={`${id}-org`}>Nombre de la organización <span className="font-normal">(opcional)</span></label>
                  <input id={`${id}-org`} autoComplete="organization" value={organizationName} onChange={(e) => setOrganizationName(e.target.value)} className={inputClass} />
                </div>
              </>
            )}
            <div className="flex flex-col gap-1.5">
              <label className={labelClass} htmlFor={`${id}-email`}>Correo</label>
              <input id={`${id}-email`} type="email" required autoComplete="email" inputMode="email" value={email} onChange={(e) => setEmail(e.target.value)} aria-invalid={!!error || undefined} aria-describedby={describedBy} className={inputClass} />
            </div>
            <div className="flex flex-col gap-1.5">
              <label className={labelClass} htmlFor={`${id}-password`}>Contraseña</label>
              <input
                id={`${id}-password`}
                type="password"
                required
                minLength={mode === 'register' ? 8 : undefined}
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                aria-invalid={!!error || undefined}
                aria-describedby={describedBy}
                className={inputClass}
              />
            </div>
            {error && <p id={errorId} role="alert" className="m-0 text-sm text-[#b42335] dark:text-[#ff9aaa]">{error}</p>}
            <button type="submit" disabled={pending || !email.trim() || !password || (mode === 'register' && !name.trim())} className={primaryClass}>
              {pending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              {mode === 'login' ? 'Iniciar sesión' : 'Crear organización'}
            </button>
          </form>

          <p className="mt-4 truncate text-[11px] text-[#68758a] dark:text-[#8f99a6]" title={serverUrl}>
            Servidor: {serverUrl.replace(/^https?:\/\//, '')}
          </p>

          {registrationAllowed && (
            <p className="mt-6 border-t border-[#e6eaef] pt-4 text-sm text-[#536174] dark:border-[#2c3138] dark:text-[#abb4c0]">
              {mode === 'login' ? (
                <>¿Tu empresa aún no usa SolarSim?{' '}
                  <button type="button" onClick={() => switchMode('register')} className={linkClass}>Crear una organización</button>
                </>
              ) : (
                <>¿Ya tienes cuenta?{' '}
                  <button type="button" onClick={() => switchMode('login')} className={linkClass}>Iniciar sesión</button>
                </>
              )}
            </p>
          )}
          {!registrationAllowed && (
            <p className="mt-6 border-t border-[#e6eaef] pt-4 text-xs text-[#536174] dark:border-[#2c3138] dark:text-[#abb4c0]">
              ¿No tienes cuenta? Pide acceso al administrador de tu organización.
            </p>
          )}
        </main>
      </div>
    </div>
  );
};
