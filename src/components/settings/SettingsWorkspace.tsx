import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, ChevronRight, Moon, Sun, UserRound, X } from 'lucide-react';
import type { SettingsTab } from '../../store/types';
import { SettingsSidebar } from './SettingsSidebar';
import { settingsSections, resolveSettingsSection, SettingsSectionId } from './settingsNavigation';
import { settingsEscapeCloses } from './settingsEscape';
import { SettingsNavigationContext } from './settingsNavigationContext';
import { initialSettingsMobileLevel, settingsEscapeAction, settingsScrollKey, type SettingsMobileLevel, type settingsIndexStatus } from './settingsMobileNav';

// En SSR (pruebas) el efecto de diseño no aplica; en el navegador sí corre antes de pintar.
const useIsomorphicLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

const GROUPS = ['Personal', 'Aplicación', 'Administración'] as const;

export interface SettingsWorkspaceProps {
  open: boolean;
  tab: SettingsTab;
  mobile: boolean;
  isDark: boolean;
  onClose: () => void;
  onToggleTheme: () => void;
  sections: Record<SettingsSectionId, React.ComponentType>;
  /** Estado breve de las filas del índice móvil («Sesión expirada», «Sin clave»). */
  indexStatus?: ReturnType<typeof settingsIndexStatus>;
  /** Nombre de la cuenta en el pie del índice móvil. */
  accountLabel?: string;
}

/**
 * Ajustes. En el escritorio (web ≥ 1024 px y Electron) es el espacio de trabajo de siempre, con la barra lateral. En el
 * móvil son dos niveles a pantalla completa: el índice de secciones y la sección elegida, con ← para volver. Las secciones
 * visitadas siguen montadas (ocultas) para no perder lo escrito, y cada nivel recupera su posición de desplazamiento.
 */
export const SettingsWorkspace: React.FC<SettingsWorkspaceProps> = ({ open, tab, mobile, isDark, onClose, onToggleTheme, sections, indexStatus = {}, accountLabel }) => {
  const [activeSection, setActiveSection] = useState<SettingsSectionId>(() => resolveSettingsSection(tab));
  const [visitedSections, setVisitedSections] = useState<Set<SettingsSectionId>>(new Set());
  const [mobileLevel, setMobileLevel] = useState<SettingsMobileLevel>(() => initialSettingsMobileLevel(tab));
  const scrollRef = useRef<HTMLElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const indexScrollRef = useRef<HTMLElement>(null);
  const indexHeadingRef = useRef<HTMLHeadingElement>(null);
  const scrollPositions = useRef(new Map<string, number>());
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const section = resolveSettingsSection(tab);
    setActiveSection(section);
    setMobileLevel(initialSettingsMobileLevel(tab));
    // El índice móvil no monta ninguna sección hasta que se elige una.
    if (mobile && tab === 'home') return;
    // Reauthentication can navigate to Account while the workspace is open.
    // Keep other visited forms mounted until their owner actually changes.
    setVisitedSections((previous) => new Set([...previous, section]));
  }, [open, tab]); // eslint-disable-line react-hooks/exhaustive-deps

  // Al ampliar de móvil (índice sin sección visitada) a escritorio, montar la sección activa sin descartar borradores.
  useEffect(() => {
    if (!open || mobile) return;
    setVisitedSections((previous) => (previous.has(activeSection) ? previous : new Set([...previous, activeSection])));
  }, [open, mobile, activeSection]);

  const level: SettingsMobileLevel = mobile ? mobileLevel : 'section';
  const saveScroll = () => {
    const element = level === 'index' ? indexScrollRef.current : scrollRef.current;
    if (element) scrollPositions.current.set(settingsScrollKey(level, activeSection), element.scrollTop);
  };
  const selectSection = (id: SettingsSectionId) => {
    if (mobile) saveScroll();
    setActiveSection(id);
    // Keep visited forms mounted so navigating does not discard local edits.
    setVisitedSections((previous) => new Set([...previous, id]));
    if (mobile) setMobileLevel('section');
  };
  const backToIndex = () => { saveScroll(); setMobileLevel('index'); };
  const backRef = useRef(backToIndex);
  backRef.current = backToIndex;

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      // Un Escape que nace dentro de un modal abierto (ofertas, confirmación) es de ese modal, no de Ajustes.
      if (!settingsEscapeCloses(event)) return;
      if (settingsEscapeAction({ mobile, level }) === 'back') backRef.current();
      else onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose, mobile, level]);

  useIsomorphicLayoutEffect(() => {
    if (!open) return;
    if (!mobile) {
      if (scrollRef.current) scrollRef.current.scrollTop = 0;
      headingRef.current?.focus();
      return;
    }
    const element = level === 'index' ? indexScrollRef.current : scrollRef.current;
    if (element) element.scrollTop = scrollPositions.current.get(settingsScrollKey(level, activeSection)) ?? 0;
    (level === 'index' ? indexHeadingRef.current : headingRef.current)?.focus({ preventScroll: true });
  }, [activeSection, open, mobile, level]);

  // Móvil: la barra superior queda inerte detrás de Ajustes (la vista ya lo está desde App).
  useEffect(() => {
    if (!open || !mobile || typeof document === 'undefined') return;
    const bars = Array.from(document.querySelectorAll<HTMLElement>('.mobile-topbar')).filter((el) => !el.hasAttribute('inert') && !rootRef.current?.contains(el));
    bars.forEach((el) => { el.setAttribute('inert', ''); el.setAttribute('aria-hidden', 'true'); });
    return () => bars.forEach((el) => { el.removeAttribute('inert'); el.removeAttribute('aria-hidden'); });
  }, [open, mobile]);

  if (!open) return null;
  const section = settingsSections.find((item) => item.id === activeSection)!;
  const mountedSections = (
    <SettingsNavigationContext.Provider value={selectSection}>
      {settingsSections.filter((item) => visitedSections.has(item.id)).map((item) => {
        const Component = sections[item.id];
        return <div key={item.id} hidden={activeSection !== item.id}><Component /></div>;
      })}
    </SettingsNavigationContext.Provider>
  );

  const onIndex = mobile && level === 'index';
  return (
    <div
      ref={rootRef}
      data-settings-shell={mobile ? 'mobile' : 'desktop'}
      data-settings-level={mobile ? level : undefined}
      role={mobile ? 'dialog' : undefined}
      aria-label={mobile ? 'Ajustes' : undefined}
      className={mobile
        ? `settings-workspace settings-mobile fixed inset-0 left-0 z-50 flex flex-col overflow-hidden ${isDark ? 'dark' : ''}`
        : `settings-workspace fixed inset-y-0 right-0 flex overflow-hidden left-16 z-40 border-l border-slate-200 dark:border-zinc-800 ${isDark ? 'dark bg-zinc-950 text-zinc-100' : 'bg-slate-50 text-slate-900'}`}
    >
      {mobile ? (
        <div className={onIndex ? 'flex min-h-0 flex-1 flex-col' : 'hidden'} hidden={!onIndex}>
          <header className="settings-m-bar">
            <h2 ref={indexHeadingRef} tabIndex={-1}>Ajustes</h2>
            <button type="button" className="settings-m-icon" onClick={onClose} aria-label="Cerrar ajustes"><X size={22} aria-hidden="true" /></button>
          </header>
          <nav ref={indexScrollRef} aria-label="Secciones de ajustes" className="settings-m-scroll settings-m-index">
            {GROUPS.map((group) => (
              <section key={group} aria-labelledby={`settings-group-${group}`}>
                <h3 id={`settings-group-${group}`} className="settings-m-group">{group}</h3>
                <ul className="settings-m-list">
                  {settingsSections.filter((item) => item.group === group).map(({ id, label, icon: Icon }) => {
                    const status = indexStatus[id];
                    return (
                      <li key={id}>
                        <button type="button" className="settings-m-row" data-section={id} onClick={() => selectSection(id)}>
                          <Icon size={20} aria-hidden="true" />
                          <span className="settings-m-row-label">{label}</span>
                          {status && <span className="settings-m-status" data-tone={status.tone}>{status.text}</span>}
                          <ChevronRight size={18} className="settings-m-chevron" aria-hidden="true" />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))}
          </nav>
          <div className="settings-m-foot">
            <button type="button" role="switch" aria-checked={isDark} className="settings-m-row" onClick={onToggleTheme}>
              {isDark ? <Moon size={20} aria-hidden="true" /> : <Sun size={20} aria-hidden="true" />}
              <span className="settings-m-row-label">Tema oscuro</span>
              <span className="settings-m-switch" aria-hidden="true" />
            </button>
            <button type="button" className="settings-m-row" onClick={() => selectSection('cuenta')}>
              <UserRound size={20} aria-hidden="true" />
              <span className="settings-m-row-label">{accountLabel || 'Cuenta'}</span>
              {indexStatus.cuenta && <span className="settings-m-status" data-tone={indexStatus.cuenta.tone}>{indexStatus.cuenta.text}</span>}
              <ChevronRight size={18} className="settings-m-chevron" aria-hidden="true" />
            </button>
          </div>
        </div>
      ) : (
        <SettingsSidebar activeSection={activeSection} onSelectSection={selectSection} onClose={onClose} isDark={isDark} onToggleTheme={onToggleTheme} />
      )}
      <div
        className={mobile ? (!onIndex ? 'flex min-h-0 flex-1 flex-col' : 'hidden') : 'flex min-w-0 flex-1 flex-col'}
        hidden={mobile ? onIndex : undefined}
      >
        <header className={mobile ? 'settings-m-bar' : 'flex min-h-16 items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 sm:px-6 dark:border-zinc-800 dark:bg-zinc-900'}>
          {mobile ? (
            <>
              <button type="button" className="settings-m-icon" onClick={backToIndex} aria-label="Volver a Ajustes"><ArrowLeft size={22} aria-hidden="true" /></button>
              <h2 ref={headingRef} tabIndex={-1}>{section.label}</h2>
              <button type="button" className="settings-m-icon" onClick={onClose} aria-label="Cerrar ajustes"><X size={22} aria-hidden="true" /></button>
            </>
          ) : (
            <h2 ref={headingRef} tabIndex={-1} className="text-sm font-semibold text-slate-800 dark:text-zinc-100 focus:outline-none">Configuración <span className="mx-3 font-normal text-slate-400" aria-hidden="true">/</span> {section.label}</h2>
          )}
        </header>
        <main ref={scrollRef} aria-label={section.label} className={mobile ? 'settings-m-scroll settings-m-section' : 'min-h-0 flex-1 overflow-y-auto px-6 py-8 lg:px-10'}>
          <div className={mobile ? undefined : 'mx-auto w-full max-w-5xl pb-12'}>
            {mountedSections}
          </div>
        </main>
      </div>
    </div>
  );
};
