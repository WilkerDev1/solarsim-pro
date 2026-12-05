import React, { useState, useRef, useEffect } from 'react';
import { useSimulationStore } from '../../store/useSimulationStore';
import { useShallow } from 'zustand/react/shallow';
import {
  Bell,
  CheckCheck,
  Trash2,
  Sparkles,
  RefreshCw,
  GitCommit,
  AlertTriangle,
  FolderKanban,
  Clock,
  X,
} from 'lucide-react';
import { TeamNotification } from '../../types';

/**
 * `controlled`: sin campana propia (el shell móvil la abre desde el menú ⋯); el panel queda fijo bajo la cabecera,
 * a ancho seguro (`100vw - 16px`) para no salirse por la izquierda a 320/360 px.
 */
export const NotificationDropdown: React.FC<{ controlled?: { open: boolean; onClose: () => void } }> = ({ controlled }) => {
  const {
    notifications,
    unreadNotificationsCount,
    markAsRead,
    markAllAsRead,
    clearNotifications,
    setActiveProject,
    sidebarTheme,
  } = useSimulationStore(useShallow((s) => ({ notifications: s.notifications, unreadNotificationsCount: s.unreadNotificationsCount, markAsRead: s.markAsRead, markAllAsRead: s.markAllAsRead, clearNotifications: s.clearNotifications, setActiveProject: s.setActiveProject, sidebarTheme: s.sidebarTheme })));

  const isDark = sidebarTheme === 'dark';
  const [ownOpen, setOwnOpen] = useState(false);
  const isOpen = controlled ? controlled.open : ownOpen;
  const onCloseRef = useRef(controlled?.onClose);
  onCloseRef.current = controlled?.onClose;
  const close = () => (onCloseRef.current ? onCloseRef.current() : setOwnOpen(false));
  const sheet = !!controlled;
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        close();
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };

    if (isOpen) {
      document.addEventListener('mousedown', handleClickOutside);
      document.addEventListener('keydown', handleKeyDown);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen]);

  const formatRelativeTime = (timestamp: string) => {
    try {
      const diff = Math.floor((Date.now() - new Date(timestamp).getTime()) / 1000);
      if (diff < 60) return 'Ahora mismo';
      if (diff < 3600) return `Hace ${Math.floor(diff / 60)} min`;
      if (diff < 86400) return `Hace ${Math.floor(diff / 3600)} h`;
      return new Date(timestamp).toLocaleDateString('es-DO', { day: 'numeric', month: 'short' });
    } catch {
      return '';
    }
  };

  const getActionIcon = (action: TeamNotification['action']) => {
    switch (action) {
      case 'CREATE':
        return <Sparkles className="w-3.5 h-3.5 text-emerald-400" />;
      case 'SNAPSHOT':
        return <GitCommit className="w-3.5 h-3.5 text-blue-400" />;
      case 'CONFLICT':
        return <AlertTriangle className="w-3.5 h-3.5 text-amber-400" />;
      case 'UPDATE':
      default:
        return <RefreshCw className="w-3.5 h-3.5 text-sky-400" />;
    }
  };

  const handleNotificationClick = (notif: TeamNotification) => {
    markAsRead(notif.id);
    if (notif.projectId) {
      setActiveProject(notif.projectId, 'project-hub');
      close();
    }
  };

  return (
    <div className="relative" ref={containerRef}>
      {/* 🔔 Bell Button */}
      {!sheet && <button
        onClick={() => setOwnOpen((prev) => !prev)}
        className={`relative p-2 rounded-xl transition-all duration-150 cursor-pointer ${
          isOpen
            ? isDark
              ? 'bg-[#27272a] text-white'
              : 'bg-slate-200 text-slate-900'
            : isDark
            ? 'text-zinc-400 hover:text-white hover:bg-[#27272a]'
            : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
        }`}
        title="Notificaciones de la organización"
      >
        <Bell className="w-4 h-4" />
        {unreadNotificationsCount > 0 && (
          <span className="absolute top-1.5 right-1.5 flex h-2 w-2">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-rose-400 opacity-75"></span>
            <span className="relative inline-flex rounded-full h-2 w-2 bg-rose-500"></span>
          </span>
        )}
      </button>}

      {/* 🪟 Notification Popover Dropdown */}
      {isOpen && (
        <div
          role={sheet ? 'dialog' : undefined}
          aria-label={sheet ? 'Avisos del equipo' : undefined}
          className={`${sheet ? 'fixed left-2 top-[calc(env(safe-area-inset-top)+116px)] w-[calc(100vw-16px)] max-h-[calc(100dvh-env(safe-area-inset-top)-132px)] flex flex-col' : 'absolute right-0 top-12 w-80 sm:w-96'} rounded-2xl shadow-2xl border z-50 overflow-hidden animate-in fade-in zoom-in-95 duration-150 bg-white border-slate-200 text-slate-900 dark:bg-[#18181b] dark:border-[#27272a] dark:text-zinc-100`}
        >
          {/* Header */}
          <div
            className={`flex items-center justify-between ${sheet ? 'pl-4 pr-1 py-1 shrink-0' : 'px-4 py-3'} border-b border-slate-100 bg-slate-50 dark:border-[#27272a] dark:bg-[#121214]`}
          >
            <div className="flex items-center gap-2">
              <span className="font-bold text-xs uppercase tracking-wider">Actividad de Equipo</span>
              {unreadNotificationsCount > 0 && (
                <span className="px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-rose-500/20 text-rose-400 border border-rose-500/30">
                  {unreadNotificationsCount} nueva{unreadNotificationsCount > 1 ? 's' : ''}
                </span>
              )}
            </div>

            <div className="flex items-center gap-1">
              {unreadNotificationsCount > 0 && (
                <button
                  onClick={markAllAsRead}
                  className={`${sheet ? 'min-h-11 px-2' : 'p-1'} rounded text-zinc-400 hover:text-emerald-400 transition-colors text-[11px] font-medium flex items-center gap-1`}
                  title="Marcar todas como leídas"
                >
                  <CheckCheck className="w-3.5 h-3.5" />
                  <span className="text-[10px]">Leídas</span>
                </button>
              )}
              {notifications.length > 0 && (
                <button
                  onClick={clearNotifications}
                  className={`${sheet ? 'w-11 h-11 flex items-center justify-center' : 'p-1'} rounded text-zinc-400 hover:text-rose-400 transition-colors`}
                  title="Vaciar notificaciones"
                  aria-label="Vaciar notificaciones"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
              {sheet && (
                <button type="button" onClick={close} aria-label="Cerrar avisos" className="w-11 h-11 flex items-center justify-center rounded-xl text-slate-500 dark:text-zinc-400">
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>

          {/* List */}
          <div className={`${sheet ? 'flex-1 min-h-0 overscroll-contain' : 'max-h-80'} overflow-y-auto divide-y divide-zinc-800/40`}>
            {notifications.length === 0 ? (
              <div className="p-8 text-center flex flex-col items-center justify-center text-zinc-400">
                <Bell className="w-8 h-8 text-zinc-600 mb-2 opacity-50" />
                <p className="text-xs font-semibold">Sin notificaciones pendientes</p>
                {!sheet && <p className="text-[11px] text-zinc-500 mt-1">
                  Los cambios de tu equipo y avisos de versión aparecerán aquí.
                </p>}
              </div>
            ) : (
              notifications.map((notif) => (
                <div
                  key={notif.id}
                  onClick={() => handleNotificationClick(notif)}
                  className={`p-3.5 transition-colors cursor-pointer flex items-start gap-3 ${
                    notif.read
                      ? isDark
                        ? 'opacity-65 hover:bg-[#202023]'
                        : 'opacity-70 hover:bg-slate-50'
                      : isDark
                      ? 'bg-amber-500/5 hover:bg-amber-500/10'
                      : 'bg-amber-50/60 hover:bg-amber-50'
                  }`}
                >
                  <div className="p-1.5 rounded-lg bg-[#27272a] shrink-0 mt-0.5">
                    {getActionIcon(notif.action)}
                  </div>

                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-1 mb-0.5">
                      <span className="text-xs font-bold truncate">
                        {notif.authorName}
                      </span>
                      <span className="text-[10px] text-zinc-500 font-mono shrink-0">
                        {formatRelativeTime(notif.timestamp)}
                      </span>
                    </div>

                    <p className="text-xs text-zinc-300 line-clamp-2 leading-snug">
                      {notif.message}
                    </p>

                    {(notif.clientName || notif.projectCode) && (
                      <div className="flex items-center gap-1.5 mt-1.5 text-[10px] font-mono text-zinc-400">
                        <FolderKanban className="w-3 h-3 text-zinc-500" />
                        <span className="truncate">
                          {notif.projectCode && `[${notif.projectCode}] `}
                          {notif.clientName}
                        </span>
                      </div>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
};
