import React from 'react';
import { useShallow } from 'zustand/react/shallow';
import { Building2, Laptop, LogIn, RefreshCw, UserPlus } from 'lucide-react';
import { issuerDisplayName } from '../../../../shared/documentTexts';
import { useSimulationStore } from '../../../store/useSimulationStore';
import { canWrite } from '../../../../shared/permissions';
import { pendingUploads } from '../../../store/sync/projectReconciliation';
import { folderHold, heldProposalsText, isForeignFolderConflict } from '../../../utils/folderConflicts';
import { UpdateAvailableBanner } from './UpdateAvailableBanner';
import electsunEmblem from '../../../assets/electsun-emblem-transparent.png';

/**
 * Cromo común de los docks laterales (Inicio y Cotizaciones): contenedor, asa de ancho, marca y pie de cuenta. El
 * marcado de Inicio está fijado por `testSidebarChrome`: cambiar una clase aquí cambia los dos docks a la vez.
 */
export const SIDEBAR_ASIDE_CLASS =
  'relative h-full border-r border-slate-200/90 dark:border-[#27272a] bg-white dark:bg-[#161a22] flex flex-col justify-between shrink-0 select-none z-30 overflow-hidden shadow-xs transition-[width] duration-75';

/** Zona desplazable de la marca y el árbol, sobre el pie. */
export const SIDEBAR_SCROLL_CLASS = 'flex flex-col flex-1 overflow-y-auto';

/** Borde derecho que se arrastra con el ratón para cambiar el ancho (`useResizableSidebar`). */
export const SidebarResizeHandle: React.FC<{ isResizing: boolean; onMouseDown: (e: React.MouseEvent) => void }> = ({ isResizing, onMouseDown }) => (
  <div
    onMouseDown={onMouseDown}
    className={`absolute top-0 right-0 w-2 h-full cursor-col-resize z-40 transition-colors group select-none ${
      isResizing ? 'bg-emerald-500/40' : 'hover:bg-emerald-500/25'
    }`}
    title="Arrastra con el ratón para cambiar el ancho de la barra lateral"
  >
    <div
      className={`w-[2px] h-full mx-auto transition-colors ${
        isResizing ? 'bg-emerald-500' : 'group-hover:bg-emerald-500/60'
      }`}
    />
  </div>
);

/** Marca: emblema de Electsun, «SolarSim» y la insignia PRO. `hidden` la oculta (hoja móvil de Inicio). */
export const SidebarBrandHeader: React.FC<{ hidden?: boolean }> = ({ hidden = false }) => (
  <div className={`p-4 pb-3.5 border-b border-slate-100 dark:border-[#222734] items-center justify-between ${hidden ? 'hidden' : 'flex'}`}>
    <div className="flex items-center gap-2.5">
      <img
        src={electsunEmblem}
        alt="Electsun Emblem"
        className="w-7 h-7 object-contain select-none shrink-0 drop-shadow-2xs"
      />
      <div className="flex items-center gap-1.5">
        <h2 className="text-base font-extrabold tracking-tight text-slate-900 dark:text-white">
          SolarSim
        </h2>
        <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-md bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-400">
          PRO
        </span>
      </div>
    </div>
  </div>
);

/**
 * Pie de cuenta: aviso de actualización y, con sesión, «Gestionar equipo» y el perfil; sin cuenta, la empresa activa y
 * el modo local con el acceso a la nube. `hidden` lo oculta (hoja móvil de Inicio, donde ya está en el cajón).
 */
export const SidebarAccountFooter: React.FC<{ hidden?: boolean }> = ({ hidden = false }) => {
  const { syncSettings, openSettingsModal, localUserProfile, getActiveCompany, setActiveView } = useSimulationStore(useShallow((s) => ({
    syncSettings: s.syncSettings, openSettingsModal: s.openSettingsModal, localUserProfile: s.localUserProfile, getActiveCompany: s.getActiveCompany,
    setActiveView: s.setActiveView, companies: s.companies, activeCompanyId: s.activeCompanyId,
  })));
  const currentUser = syncSettings.currentUser;
  const activeCompany = getActiveCompany();
  return (
    <div className={`p-4 border-t border-slate-100 dark:border-[#222734] flex-col gap-3 shrink-0 ${hidden ? 'hidden' : 'flex'}`}>
      <UpdateAvailableBanner />
      {currentUser ? (
        <>
          {/* Botón Invitar Teammates */}
          <button
            onClick={() => openSettingsModal('account')}
            className="w-full py-2 px-3 rounded-xl text-xs font-semibold text-slate-700 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-[#202634] transition-colors flex items-center gap-2 cursor-pointer"
          >
            <UserPlus className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
            <span>Gestionar equipo</span>
          </button>

          {/* Píldora de Perfil del Usuario Activo */}
          <div
            onClick={() => openSettingsModal('account')}
            className="p-2.5 rounded-xl bg-slate-50 dark:bg-[#1f2532] border border-slate-200/70 dark:border-[#2a3344] flex items-center gap-3 cursor-pointer hover:bg-slate-100/80 dark:hover:bg-[#252c3c] transition-all shadow-2xs group"
            title="Cuenta de organización conectada"
          >
            <div className="w-8 h-8 rounded-full bg-gradient-to-tr from-emerald-400 to-sky-500 text-white font-bold text-xs flex items-center justify-center shadow-xs">
              {currentUser.name ? currentUser.name.charAt(0).toUpperCase() : 'U'}
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="font-bold text-xs text-slate-900 dark:text-white truncate font-mono">
                  {currentUser.name}
                </span>
                <span className="text-[9px] px-1 py-0.2 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 rounded font-mono font-semibold">
                  {currentUser.role}
                </span>
              </div>
              <span className="block text-[10px] text-slate-500 dark:text-zinc-400 truncate">
                {currentUser.email}
              </span>
            </div>
          </div>
        </>
      ) : (
        <>
          {/* Botón Acceso Rápido a Empresas */}
          <button
            onClick={() => setActiveView('companies-hub')}
            className="w-full py-2 px-3 rounded-xl text-xs font-semibold text-slate-700 dark:text-zinc-300 bg-emerald-50/60 dark:bg-emerald-950/30 border border-emerald-200/60 dark:border-emerald-800/40 hover:bg-emerald-100/60 dark:hover:bg-emerald-900/40 transition-colors flex items-center justify-between cursor-pointer"
            title="Gestionar empresas, logos y membretes"
          >
            <div className="flex items-center gap-2 truncate">
              <Building2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <span className="truncate">{issuerDisplayName(activeCompany)}</span>
            </div>
            <span className="text-[10px] text-emerald-700 dark:text-emerald-300 font-mono font-semibold shrink-0">
              Perfiles
            </span>
          </button>

          {/* Píldora de Modo Local (Sin Cuenta) */}
          <div
            onClick={() => openSettingsModal('sync')}
            className="p-2.5 rounded-xl bg-slate-50 dark:bg-[#1f2532] border border-slate-200/70 dark:border-[#2a3344] flex items-center gap-3 cursor-pointer hover:bg-slate-100/80 dark:hover:bg-[#252c3c] transition-all shadow-2xs group"
            title="Modo local sin cuenta. Clic para conectar con organización en la nube."
          >
            <div className="w-8 h-8 rounded-full bg-slate-200 dark:bg-[#283244] text-slate-600 dark:text-zinc-300 font-bold text-xs flex items-center justify-center shrink-0">
              <Laptop className="w-4 h-4 text-slate-500 dark:text-zinc-400" />
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="font-bold text-xs text-slate-800 dark:text-zinc-200 truncate">
                  {localUserProfile.name || 'Modo Local'}
                </span>
                <span className="text-[9px] px-1 py-0.2 bg-amber-500/10 text-amber-600 dark:text-amber-400 rounded font-mono font-semibold">
                  Sin Cuenta
                </span>
              </div>
              <span className="block text-[10px] text-emerald-600 dark:text-emerald-400 truncate flex items-center gap-1 mt-0.5 font-medium group-hover:underline">
                <LogIn className="w-3 h-3 inline" /> Conectar Nube / Login
              </span>
            </div>
          </div>
        </>
      )}
    </div>
  );
};

/**
 * Avisos de carpetas, encima del listado de carpetas de los dos docks: fallo de sincronización (con «Sincronizar
 * carpetas»), propuestas que no suben por la carpeta de otra cuenta y una carpeta que cambió o se borró en el servidor
 * mientras se editaba aquí (con sus dos resoluciones). Sin avisos no pinta nada.
 */
export function SidebarFolderSyncNotices() {
  const { folderSyncFeedback, folderChanges, resolveFolderConflict, syncFoldersWithServer, folders, userId } = useSimulationStore(useShallow((s) => ({
    folderSyncFeedback: s.folderSyncFeedback, folderChanges: s.folderChanges, resolveFolderConflict: s.resolveFolderConflict, syncFoldersWithServer: s.syncFoldersWithServer,
    folders: s.folders, userId: s.syncSettings.currentUser?.id,
  })));
  // Solo lo que retiene otra cuenta: lo propio sale en la pasada siguiente.
  const heldText = useSimulationStore((s) => {
    const { currentUser: user, serverUrl } = s.syncSettings;
    if (!user || !canWrite(user)) return null;
    return heldProposalsText(pendingUploads(s.projects, serverUrl, user.organizationId)
      .flatMap((project) => folderHold(project.folderId, s, user.id) ?? []).filter((hold) => hold.foreign));
  });
  return (
    <>
      {folderSyncFeedback && <div role="status" className="px-3 py-2 text-xs text-amber-700 dark:text-amber-200">
        <p>{folderSyncFeedback}</p>
        <button type="button" onClick={() => void syncFoldersWithServer()} className="mt-2 flex gap-2 items-center underline"><RefreshCw size={12} /> Sincronizar carpetas</button>
      </div>}
      {heldText && <p role="status" className="px-3 py-2 text-xs text-amber-700 dark:text-amber-200">{heldText}</p>}
      {Object.entries(folderChanges).filter(([,change]) => change.serverFolder && !isForeignFolderConflict(change, userId)).map(([id,change]) => <div key={id} role="alert" className="px-3 py-2 text-xs text-amber-700 dark:text-amber-200">
        <p>La carpeta «{change.serverFolder!.name}» cambió en el servidor.</p>
        <div className="flex flex-wrap gap-3 mt-2">
          <button type="button" className="underline" onClick={() => resolveFolderConflict(id,'accept_server')}>Usar versión del servidor</button>
          <button type="button" className="underline" onClick={() => resolveFolderConflict(id,'keep_local')}>Guardar mis cambios</button>
        </div>
      </div>)}
      {Object.entries(folderChanges).filter(([,change]) => change.serverDeleted && !isForeignFolderConflict(change, userId)).map(([id]) => <div key={id} role="alert" className="px-3 py-2 text-xs text-amber-700 dark:text-amber-200">
        <p>La carpeta «{folders.find((f) => f.id === id)?.name}» se eliminó en el servidor y aquí tiene cambios sin enviar. Sus propuestas se conservan, sin carpeta.</p>
        <div className="flex flex-wrap gap-3 mt-2">
          <button type="button" className="underline" onClick={() => resolveFolderConflict(id,'accept_server')}>Descartar mi copia</button>
          <button type="button" className="underline" onClick={() => resolveFolderConflict(id,'keep_local')}>Conservar como carpeta nueva</button>
        </div>
      </div>)}
    </>
  );
}
