import type { ReactNode } from 'react';
import { Lock, LogOut } from 'lucide-react';
import type { AccountProfile } from '../../../../shared/accounts';
import type { UserProfile } from '../../../types';
import { initials, roleLabel } from '../accountLabels';

/** Datos propios. Sin la ficha del servidor (sin conexión y sin haberla cargado) se enseña la cuenta de la sesión. */
export function MyAccountCard({ user, profile, heading, locked, onEdit, onPassword, onSignOut }: {
  user: UserProfile; profile: AccountProfile | null; heading?: ReactNode; locked: boolean;
  onEdit: (opener: HTMLElement) => void; onPassword: (opener: HTMLElement) => void; onSignOut: () => void;
}) {
  const shown = profile ?? user;
  const datum = (label: string, value: string | null | undefined) => (
    <div className="cb-datum"><dt>{label}</dt><dd className={value ? undefined : 'cb-empty'}>{value || (profile ? 'Sin indicar' : 'Sin cargar')}</dd></div>
  );
  return (
    <section className="cb-card ac-mine" aria-label="Mi cuenta">
      {heading}
      <div className="ac-mine-row">
        <div className="ac-person">
          <span className="cb-avatar ac-avatar-large" aria-hidden="true">{initials(shown.name)}</span>
          <div><strong>{shown.name}</strong><span>{shown.email} · {roleLabel(shown.role)}</span></div>
        </div>
        <dl>{datum('Cargo', profile?.jobTitle)}{datum('Teléfono', profile?.phone)}</dl>
        <div className="ac-mine-actions">
          <button type="button" disabled={locked || !profile} onClick={(event) => onEdit(event.currentTarget)}>Editar datos</button>
          <button type="button" disabled={locked} onClick={(event) => onPassword(event.currentTarget)}><Lock size={15} aria-hidden="true" />Cambiar contraseña</button>
          <button type="button" onClick={onSignOut}><LogOut size={15} aria-hidden="true" />Cerrar sesión</button>
        </div>
      </div>
    </section>
  );
}
