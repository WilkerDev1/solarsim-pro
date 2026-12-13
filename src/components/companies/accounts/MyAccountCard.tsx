import type { ReactNode } from 'react';
import { Lock, LogOut } from 'lucide-react';
import type { ConsultantIdentity } from '../../../features/session/knownAccount';
import { initials, roleLabel } from '../accountLabels';

/** Datos propios, también sin conexión. `known`: la ficha del servidor llegó alguna vez; sin ella no hay versión que editar. */
export function MyAccountCard({ identity, known, heading, locked, busy, onEdit, onPassword, onSignOut }: {
  identity: ConsultantIdentity; known: boolean; heading?: ReactNode; locked: boolean;
  /** Hay un cambio en marcha: se espera sin perder el foco (`aria-disabled`); quien abre los formularios lo comprueba. */
  busy?: boolean;
  onEdit: (opener: HTMLElement) => void; onPassword: (opener: HTMLElement) => void; onSignOut: () => void;
}) {
  const datum = (label: string, value: string) => (
    <div className="cb-datum"><dt>{label}</dt><dd className={value ? undefined : 'cb-empty'}>{value || (known ? 'Sin indicar' : 'Sin cargar')}</dd></div>
  );
  return (
    <section className="cb-card ac-mine" aria-label="Mi cuenta">
      {heading}
      <div className="ac-mine-row">
        <div className="ac-person">
          <span className="cb-avatar ac-avatar-large" aria-hidden="true">{initials(identity.name)}</span>
          <div><strong>{identity.name}</strong><span>{identity.email} · {roleLabel(identity.role!)}</span></div>
        </div>
        <dl>{datum('Cargo', identity.jobTitle)}{datum('Teléfono', identity.phone)}</dl>
        <div className="ac-mine-actions">
          <button type="button" disabled={locked || !known} aria-disabled={busy || undefined} onClick={(event) => onEdit(event.currentTarget)}>Editar datos</button>
          <button type="button" disabled={locked} aria-disabled={busy || undefined} onClick={(event) => onPassword(event.currentTarget)}><Lock size={15} aria-hidden="true" />Cambiar contraseña</button>
          <button type="button" onClick={onSignOut}><LogOut size={15} aria-hidden="true" />Cerrar sesión</button>
        </div>
      </div>
    </section>
  );
}
