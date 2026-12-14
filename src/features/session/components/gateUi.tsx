/** Piezas comunes de las pantallas de la puerta de acceso (entrar, cambiar contraseña, cuenta suspendida, primera configuración). */
import React, { useEffect, useId, useRef, useState } from 'react';
import { Eye, EyeOff, Loader2, Wifi } from 'lucide-react';
import { InfoTip } from '../../../components/simulator/params/ui/InfoTip';

// Vite copia el logo como recurso; fuera de Vite (pruebas) es una URL de archivo que nadie descarga.
const LOGO_COLOR = new URL('../../../assets/electsun-logo-color.png', import.meta.url).href;
const LOGO_WHITE = new URL('../../../assets/electsun-logo-white.png', import.meta.url).href;

export const inputClass =
  'w-full min-h-[44px] sm:min-h-[42px] rounded-lg border border-[#dce2e8] bg-white px-3 py-2.5 text-base text-[#182230] sm:text-sm placeholder:text-[#8792a2] focus-visible:outline-none focus-visible:border-[#087b58] focus-visible:ring-1 focus-visible:ring-[#087b58] dark:border-[#363b43] dark:bg-[#141619] dark:text-[#f1f3f5] dark:placeholder:text-[#7d8693] dark:focus-visible:border-[#6be0b5] dark:focus-visible:ring-[#6be0b5] aria-[invalid=true]:border-[#b42335] dark:aria-[invalid=true]:border-[#ff9aaa]';
export const labelClass = 'text-[13px] font-medium text-[#182230] dark:text-[#f1f3f5]';
// Zonas táctiles (DESIGN.md, «Shell web móvil»): 44 px en el móvil (48 px «Entrar»); en PC, las de siempre.
const primaryBase =
  'inline-flex items-center justify-center gap-2 rounded-lg bg-[#087b58] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#066344] disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#087b58] focus-visible:ring-offset-2 dark:focus-visible:ring-[#6be0b5] dark:focus-visible:ring-offset-[#1c1f23]';
export const primaryClass = `${primaryBase} min-h-[48px] sm:min-h-[42px]`;
export const primarySmallClass = `${primaryBase} min-h-[44px] sm:min-h-[38px] text-[13px]`;
export const secondaryClass =
  'inline-flex min-h-[44px] sm:min-h-[38px] items-center justify-center rounded-lg border border-[#dce2e8] bg-white px-3 py-2 text-[13px] font-medium text-[#182230] hover:bg-[#f6f8fa] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#087b58] dark:border-[#363b43] dark:bg-[#1c1f23] dark:text-[#f1f3f5] dark:hover:bg-[#24282e] dark:focus-visible:ring-[#6be0b5]';
export const mutedText = 'text-[#536174] dark:text-[#abb4c0]';
export const cardClass =
  'w-full flex-1 px-5 py-8 sm:max-w-[420px] sm:flex-none sm:rounded-xl sm:border sm:border-[#dce2e8] sm:bg-white sm:p-8 sm:shadow-xl sm:dark:border-[#363b43] sm:dark:bg-[#1c1f23]';

/** Título de pantalla: recibe el foco al cambiar de pantalla o de estado (no al abrir la app). */
export const titleClass = 'm-0 text-xl font-semibold leading-snug tracking-tight focus:outline-none';
export function useFocusOnChange(ref: React.RefObject<HTMLElement | null>, key: string, focusOnMount: boolean): void {
  const previous = useRef<string | null>(focusOnMount ? null : key);
  useEffect(() => {
    if (previous.current === key) return;
    previous.current = key;
    ref.current?.focus();
  }, [key, ref]);
}

/** Diálogo modal nativo de la sesión: se abre al montarse y se cierra al desmontarse; Escape pasa por `onDismiss`. */
export const GateDialog: React.FC<{ testId: string; titleId: string; isDark: boolean; onDismiss: () => void; children: React.ReactNode }> = ({ testId, titleId, isDark, onDismiss, children }) => {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = ref.current;
    if (element && !element.open) element.showModal?.();
    return () => { if (element?.open) element.close(); };
  }, []);
  return (
    <dialog
      ref={ref}
      aria-modal="true"
      aria-labelledby={titleId}
      data-testid={testId}
      onCancel={(event) => { event.preventDefault(); onDismiss(); }}
      onKeyDown={(event) => event.stopPropagation()}
      className={`${isDark ? 'dark ' : ''}m-auto w-[calc(100%-2rem)] max-w-md rounded-xl border border-[#dce2e8] bg-white p-6 text-[#182230] shadow-2xl backdrop:bg-black/50 dark:border-[#363b43] dark:bg-[#1c1f23] dark:text-[#f1f3f5]`}
    >
      {children}
    </dialog>
  );
};

export function useOnline(): boolean {
  const [online, setOnline] = useState(() => typeof navigator === 'undefined' || navigator.onLine !== false);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine !== false);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => { window.removeEventListener('online', update); window.removeEventListener('offline', update); };
  }, []);
  return online;
}

export const Brand: React.FC<{ isDark: boolean; staging: boolean; compact?: boolean; logoOnly?: boolean }> = ({ isDark, staging, compact, logoOnly }) => (
  <div className="flex items-center justify-between gap-3">
    <img src={isDark ? LOGO_WHITE : LOGO_COLOR} alt="Electsun" className={`${compact ? 'h-11' : 'h-12'} w-auto max-w-[220px]`} />
    <div className="flex flex-col items-end gap-1">
      {!logoOnly && <span className={`text-xs font-medium ${mutedText}`}>SolarSim Pro</span>}
      {staging && (
        <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-semibold text-amber-900 dark:bg-amber-950/70 dark:text-amber-200">Entorno de pruebas</span>
      )}
    </div>
  </div>
);


/** Botón del ojo dentro de un campo de contraseña. */
export const PasswordToggle: React.FC<{ shown: boolean; onToggle: () => void }> = ({ shown, onToggle }) => (
  <button
    type="button"
    onClick={onToggle}
    aria-label={shown ? 'Ocultar contraseña' : 'Mostrar contraseña'}
    aria-pressed={shown}
    className={`absolute right-0 top-1/2 flex h-11 w-11 -translate-y-1/2 sm:right-1 sm:h-9 sm:w-9 items-center justify-center rounded-md ${mutedText} hover:text-[#182230] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#087b58] dark:hover:text-[#f1f3f5]`}
  >
    {shown ? <EyeOff className="h-[18px] w-[18px]" aria-hidden="true" /> : <Eye className="h-[18px] w-[18px]" aria-hidden="true" />}
  </button>
);

export interface GateCardProps { isDark: boolean; staging: boolean; focusOnMount?: boolean }

/** Pantalla de la puerta: marca, título (recibe el foco al llegar a ella), explicación y, si hay, la cuenta. */
export const GateCard: React.FC<GateCardProps & {
  /** Identifica la pantalla: al cambiar, el foco va al título. */
  screen: string; stage?: string; title: string; tip?: { label: string; text: string }; lead: React.ReactNode; detail?: React.ReactNode;
  compact?: boolean; logoOnly?: boolean; children: React.ReactNode;
}> = ({ isDark, staging, focusOnMount = false, screen, stage, title, tip, lead, detail, compact, logoOnly, children }) => {
  const titleId = `${useId()}-title`;
  const titleRef = useRef<HTMLHeadingElement>(null);
  useFocusOnChange(titleRef, screen, focusOnMount);
  const heading = <h1 id={titleId} ref={titleRef} tabIndex={-1} className={titleClass}>{title}</h1>;
  return (
    <main aria-labelledby={titleId} data-testid="access-gate" data-stage={stage} className={`${cardClass} flex flex-col gap-6`}>
      <Brand isDark={isDark} staging={staging} compact={compact} logoOnly={logoOnly} />
      <div className="flex flex-col gap-1.5">
        {tip ? <div className="flex items-center gap-1.5">{heading}<InfoTip label={tip.label} text={tip.text} /></div> : heading}
        <p className={`m-0 text-sm leading-relaxed ${mutedText}`}>{lead}</p>
        {detail}
      </div>
      {children}
    </main>
  );
};
export const AccountEmail: React.FC<{ children: React.ReactNode }> = ({ children }) => <p className="m-0 mt-1 break-all text-[13px]">{children}</p>;
export const errorText = 'm-0 text-[13px] text-[#b42335] dark:text-[#ff9aaa]';

export const OfflineAlert: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <p role="alert" className="m-0 flex items-center gap-1.5 text-xs font-medium text-[#b42335] dark:text-[#ff9aaa]"><Wifi className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />{children}</p>
);
export const SubmitButton: React.FC<{ pending: boolean; disabled: boolean; children: React.ReactNode }> = ({ pending, disabled, children }) => (
  <button type="submit" disabled={pending || disabled} className={primaryClass}>{pending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}{children}</button>
);
/** El gestor de contraseñas necesita saber de qué cuenta es la que se escribe. */
export const HiddenAccount: React.FC<{ email: string }> = ({ email }) => (
  <input type="text" name="username" autoComplete="username" value={email} readOnly tabIndex={-1} aria-hidden="true" className="sr-only" />
);
/** Otra persona entra tras «Cerrar sesión», que antes pregunta por lo pendiente. */
export const NotYouFooter: React.FC<{ name?: string; onSignOut: () => void }> = ({ name, onSignOut }) => {
  const firstName = name?.trim().split(/\s+/)[0];
  return (
    <div className="flex items-center justify-between gap-3 border-t border-[#e6eaef] pt-4 dark:border-[#2c3138]">
      <span className={`text-xs ${mutedText}`}>{firstName ? `¿No eres ${firstName}?` : '¿No es tu cuenta?'}</span>
      <button type="button" onClick={onSignOut} className="inline-flex min-h-[44px] items-center rounded text-[13px] font-medium text-[#067451] underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#087b58] sm:min-h-0 dark:text-[#6be0b5]">Cerrar sesión</button>
    </div>
  );
};
