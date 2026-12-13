import { useRef, useState } from 'react';
import { Check, CircleCheck, Copy } from 'lucide-react';
import type { TeamAccount } from '../../../../shared/accounts';
import { confirmAction } from '../../common/confirmAction';
import { initials, roleLabel } from '../accountLabels';
import { AccountDialog } from './AccountDialog';

/**
 * La contraseña temporal, una sola vez. Llega como propiedad desde la respuesta de la API y desaparece al cerrar: no pasa
 * por el store, el disco ni la consola, y solo se copia si alguien pulsa «Copiar».
 */
export function TemporaryPasswordDialog({ account, password, created, onClose, returnFocus }: {
  account: TeamAccount; password: string; created: boolean; onClose: () => void; returnFocus: () => HTMLElement | null;
}) {
  const [copied, setCopied] = useState<'yes' | 'failed' | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const firstName = account.name.split(/\s+/)[0];
  const copy = async () => {
    try { await navigator.clipboard.writeText(password); setCopied('yes'); } catch { setCopied('failed'); input.current?.select(); }
  };
  const dismiss = async () => {
    if (copied === 'yes' || await confirmAction({
      title: 'Cerrar sin copiar', message: `La contraseña temporal de ${firstName} no volverá a mostrarse. Si la pierdes, tendrás que restablecerla.`, confirmLabel: 'Cerrar', tone: 'danger',
    })) onClose();
  };
  return (
    <AccountDialog
      title={created ? 'Cuenta creada' : 'Contraseña restablecida'}
      icon={<CircleCheck size={22} className="ac-ok" aria-hidden="true" />}
      onClose={() => void dismiss()}
      returnFocus={returnFocus}
      footer={<button type="button" className="cc-primary" onClick={() => void dismiss()}>Listo</button>}
    >
      <div className="ac-person ac-person-box">
        <span className="cb-avatar ac-avatar" aria-hidden="true">{initials(account.name)}</span>
        <div><strong>{account.name}</strong><span>{[account.email, roleLabel(account.role), account.jobTitle].filter(Boolean).join(' · ')}</span></div>
      </div>
      <div className="cb-field">
        <div className="cb-label"><label htmlFor="ac-temporary">Contraseña temporal</label></div>
        <div className="ac-secret">
          <input ref={input} id="ac-temporary" readOnly autoComplete="off" spellCheck={false} value={password} aria-describedby="ac-temporary-note" onFocus={(event) => event.currentTarget.select()} />
          <button type="button" data-autofocus="" onClick={() => void copy()}>
            {copied === 'yes' ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
            {copied === 'yes' ? 'Copiada' : 'Copiar'}
          </button>
        </div>
        <div id="ac-temporary-note" className="ac-notes">
          <p>Se muestra solo esta vez. Entrégala a {firstName} por un canal privado.</p>
          <p>{account.status === 'pending_first_access' ? 'Al entrar por primera vez' : 'Al entrar'}, la app le pedirá crear su propia contraseña.</p>
        </div>
        <p className="cb-message" role="status">{copied === 'yes' ? 'Contraseña copiada al portapapeles.' : copied === 'failed' ? 'No se pudo copiar: está seleccionada para que la copies a mano.' : ''}</p>
      </div>
    </AccountDialog>
  );
}
