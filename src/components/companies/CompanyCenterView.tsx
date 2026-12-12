import { useCallback, useRef, useState } from 'react';
import { ArrowLeft, Building2, UserRound, Users } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { isAdminRole } from '../../../shared/permissions';
import { useSimulationStore } from '../../store/useSimulationStore';
import { draftOwnerKey } from '../../utils/draftOwnerKey';
import { useShellMode } from '../../features/shell/useShellMode';
import { CompanyBrandPage } from './CompanyBrandPage';
import { TeamAccountsTab } from './TeamAccountsTab';
import { initials, roleLabel } from './accountLabels';
import './company-center.css';

type CompanyTab = 'brand' | 'accounts';
/** Pregunta de la página abierta antes de salir con cambios sin guardar; `null` si no hay nada que proteger. */
export type LeaveGuard = (() => Promise<boolean>) | null;

/** «Empresa»: una barra superior común con dos páginas (docs/COMPANY_CENTER.md). */
export function CompanyCenterView() {
  const { syncSettings, workspaceScope, sidebarTheme, setActiveView } = useSimulationStore(useShallow((s) => ({
    syncSettings: s.syncSettings, workspaceScope: s.workspaceScope, sidebarTheme: s.sidebarTheme, setActiveView: s.setActiveView,
  })));
  const mobile = useShellMode() === 'mobile';
  const [tab, setTab] = useState<CompanyTab>('brand');
  const leaveGuard = useRef<LeaveGuard>(null);
  const registerLeaveGuard = useCallback((guard: LeaveGuard) => { leaveGuard.current = guard; }, []);
  const user = syncSettings.currentUser;
  const admin = isAdminRole(user?.role);
  // Los borradores son de una cuenta y un espacio: renovar el token los conserva; cambiar de cuenta los descarta.
  const owner = draftOwnerKey(workspaceScope, syncSettings);

  const leave = async (go: () => void) => {
    if (!leaveGuard.current || (await leaveGuard.current())) go();
  };
  const tabs = [
    { id: 'brand' as const, label: 'Empresa y marca', icon: Building2 },
    admin ? { id: 'accounts' as const, label: 'Cuentas del equipo', icon: Users } : { id: 'accounts' as const, label: 'Mi cuenta', icon: UserRound },
  ];

  return (
    <div className="company-center" data-theme={sidebarTheme}>
      <header>
        {!mobile && (
          <>
            <button type="button" aria-label="Volver a propuestas" onClick={() => void leave(() => setActiveView('dashboard'))}>
              <ArrowLeft size={16} aria-hidden="true" />
              Propuestas
            </button>
            <span className="cb-header-divider" aria-hidden="true" />
          </>
        )}
        <nav aria-label="Empresa" className="cb-tabs">
          {tabs.map(({ id, label, icon: Icon }) => (
            <button key={id} type="button" aria-current={tab === id ? 'page' : undefined} onClick={() => { if (tab !== id) void leave(() => setTab(id)); }}>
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
          {tab === 'brand' ? <CompanyBrandPage key={owner} registerLeaveGuard={registerLeaveGuard} /> : <TeamAccountsTab key={owner} />}
        </div>
      </main>
    </div>
  );
}
