import { useState } from 'react';
import { ArrowLeft, Building2, UserRound, Users } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { isAdminRole } from '../../../shared/permissions';
import { useSimulationStore } from '../../store/useSimulationStore';
import { draftOwnerKey } from '../../utils/draftOwnerKey';
import { useShellMode } from '../../features/shell/useShellMode';
import { confirmLeave, registerLeaveGuard } from '../../features/shell/viewLeaveGuard';
// Antes que las páginas: sus hojas de estilo parten de esta.
import './company-center.css';
import { CompanyBrandPage } from './CompanyBrandPage';
import { AccountsPage } from './accounts/AccountsPage';
import { initials, roleLabel } from './accountLabels';

type CompanyTab = 'brand' | 'accounts';

/** «Empresa»: una barra superior común con dos páginas (docs/COMPANY_CENTER.md). */
export function CompanyCenterView() {
  const { syncSettings, workspaceScope, sidebarTheme, setActiveView } = useSimulationStore(useShallow((s) => ({
    syncSettings: s.syncSettings, workspaceScope: s.workspaceScope, sidebarTheme: s.sidebarTheme, setActiveView: s.setActiveView,
  })));
  const mobile = useShellMode() === 'mobile';
  const [tab, setTab] = useState<CompanyTab>('brand');
  const user = syncSettings.currentUser;
  const admin = isAdminRole(user?.role);
  // Los borradores son de una cuenta y un espacio: renovar el token los conserva; cambiar de cuenta los descarta.
  const owner = draftOwnerKey(workspaceScope, syncSettings);

  // Salir a otra vista lo protege `App` (`useGuardedView`); cambiar de página, aquí, con la misma pregunta.
  const openTab = async (next: CompanyTab) => { if (await confirmLeave()) setTab(next); };
  const tabs = [
    { id: 'brand' as const, label: 'Empresa y marca', icon: Building2 },
    admin ? { id: 'accounts' as const, label: 'Cuentas del equipo', icon: Users } : { id: 'accounts' as const, label: 'Mi cuenta', icon: UserRound },
  ];

  return (
    <div className="company-center" data-theme={sidebarTheme}>
      <header>
        {!mobile && (
          <>
            <button type="button" aria-label="Volver a propuestas" onClick={() => setActiveView('dashboard')}>
              <ArrowLeft size={16} aria-hidden="true" />
              Propuestas
            </button>
            <span className="cb-header-divider" aria-hidden="true" />
          </>
        )}
        <nav aria-label="Empresa" className="cb-tabs">
          {tabs.map(({ id, label, icon: Icon }) => (
            <button key={id} type="button" aria-current={tab === id ? 'page' : undefined} onClick={() => { if (tab !== id) void openTab(id); }}>
              <Icon size={16} aria-hidden="true" />
              {label}
            </button>
          ))}
        </nav>
        {!mobile && user && (
          <div className="cb-user">
            <span className="cb-avatar" aria-hidden="true">{initials(user.name)}</span>
            <div>
              <span className="cb-user-name">{user.name}</span>
              <span className="cb-user-role">{roleLabel(user.role)}</span>
            </div>
          </div>
        )}
      </header>
      <main>
        <div className="cb-content">
          {tab === 'brand' ? <CompanyBrandPage key={owner} registerLeaveGuard={registerLeaveGuard} /> : <AccountsPage key={owner} registerLeaveGuard={registerLeaveGuard} />}
        </div>
      </main>
    </div>
  );
}
