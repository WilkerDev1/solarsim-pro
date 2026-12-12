import { isAdminRole } from '../../../shared/permissions';
import { useSimulationStore } from '../../store/useSimulationStore';
import type { RegisterLeaveGuard } from '../../features/shell/viewLeaveGuard';
import { OrganizationSection } from '../settings/sections/OrganizationSection';
import { roleLabel } from './accountLabels';

/**
 * Segunda página de «Empresa», PROVISIONAL: la gestión de cuentas que ya funciona con la API actual (ADMIN) o los datos
 * de la sesión (los demás). La fase «Cuentas del equipo» / «Mi cuenta» sustituye este componente entero.
 */
export function TeamAccountsTab({ registerLeaveGuard }: { registerLeaveGuard: RegisterLeaveGuard }) {
  const user = useSimulationStore((s) => s.syncSettings.currentUser);
  const requestSignIn = useSimulationStore((s) => s.requestSignIn);
  if (isAdminRole(user?.role))
    return (
      <>
        <h1>Cuentas del equipo</h1>
        <div className="cb-card"><OrganizationSection registerLeaveGuard={registerLeaveGuard} /></div>
      </>
    );
  return (
    <>
      <h1>Mi cuenta</h1>
      <div className="cb-card">
        {user ? (
          <dl className="cb-grid">
            <div className="cb-datum"><dt>Nombre</dt><dd>{user.name}</dd></div>
            <div className="cb-datum"><dt>Correo</dt><dd>{user.email}</dd></div>
            <div className="cb-datum"><dt>Rol</dt><dd>{roleLabel(user.role)}</dd></div>
          </dl>
        ) : (
          <div className="cb-status">
            <span>Sin sesión iniciada.</span>
            <button type="button" className="cb-link" onClick={requestSignIn}>Iniciar sesión</button>
          </div>
        )}
      </div>
    </>
  );
}
