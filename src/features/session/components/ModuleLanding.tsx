import React from 'react';
import { Boxes, ReceiptText, Users, Zap, Archive, type LucideIcon } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useSimulationStore } from '../../../store/useSimulationStore';
import { can, LEVEL_LABELS, subjectPermissions, type PermissionModule } from '../../../../shared/permissions';
import { useQuotationsFeature } from '../../application/quotationsFeature';
import { useShellMode } from '../../shell/useShellMode';
import { workspaceScope } from '../../../store/sync/organizationWorkspace';
import { restrictedArchiveOf, restrictedCount } from '../../../store/sync/permissionScope';
import type { SimulationStore } from '../../../store/types';

interface Destination { module: PermissionModule; title: string; detail: string; Icon: LucideIcon; open: (store: SimulationStore) => void }

/** Accesos del aterrizaje, en el orden del dock. Solo los módulos que la cuenta ve. */
const DESTINATIONS: readonly Destination[] = [
  { module: 'catalog', title: 'Catálogo de equipos', detail: 'Paneles, inversores y baterías, con sus fichas, ofertas y precios de proveedor.', Icon: Boxes, open: (s) => s.openSettingsModal('equipment') },
  { module: 'tariffs', title: 'Tarifas', detail: 'Pliego tarifario de cada distribuidora que usan las propuestas.', Icon: Zap, open: (s) => s.openSettingsModal('tariffs') },
  { module: 'quotations', title: 'Cotizaciones', detail: 'Catálogo y editor de cotizaciones.', Icon: ReceiptText, open: (s) => { s.setIsTrashActive(false); s.setActiveView('quotations-hub'); } },
  { module: 'clients', title: 'Clientes y proveedores', detail: 'Directorio de clientes y proveedores.', Icon: Users, open: (s) => { s.setIsTrashActive(false); s.setActiveView('clients-hub'); } },
];

/**
 * Inicio de una cuenta sin acceso a Propuestas (p. ej. CATALOGO, ADR 0016): en lugar de la lista y el árbol de propuestas,
 * un estado vacío con accesos a los módulos que sí tiene y, si quedó trabajo sin enviar de un módulo perdido, cuánto.
 */
export function ModuleLanding() {
  const { user, archived } = useSimulationStore(useShallow((s) => ({
    user: s.syncSettings.currentUser,
    archived: restrictedCount(restrictedArchiveOf(s.restrictedArchive, workspaceScope(s.syncSettings), s.syncSettings.currentUser?.id)),
  })));
  const quotations = useQuotationsFeature();
  const mobile = useShellMode() === 'mobile';
  const levels = subjectPermissions(user);
  const destinations = DESTINATIONS.filter(({ module }) => can(user, module, 'view') && (module !== 'quotations' || quotations));
  const firstName = user?.name?.trim().split(/\s+/)[0];
  return (
    <div data-testid="module-landing" className={`flex-1 overflow-y-auto w-full h-full ${mobile ? 'p-4' : 'p-6 lg:p-8'} bg-slate-50 text-slate-900 dark:bg-zinc-950 dark:text-zinc-100`}>
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 pb-12 pt-2 lg:pt-10">
        <header className="flex flex-col gap-2">
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-white">{firstName ? `Hola, ${firstName}` : 'Inicio'}</h1>
          <p className="max-w-2xl text-sm leading-relaxed text-slate-600 dark:text-zinc-400">
            Tu cuenta no tiene acceso a las propuestas. Desde aquí trabajas con los módulos que tienes asignados; si necesitas otro, pídeselo a un administrador.
          </p>
        </header>
        {destinations.length ? (
          <ul className={`grid gap-3 ${mobile ? 'grid-cols-1' : 'grid-cols-2'}`} aria-label="Tus módulos">
            {destinations.map(({ module, title, detail, Icon, open }) => (
              <li key={module}>
                <button type="button" onClick={() => open(useSimulationStore.getState())}
                  className="group flex h-full w-full items-start gap-3 rounded-xl border border-slate-200 bg-white p-4 text-left shadow-2xs transition-colors hover:border-emerald-400 hover:bg-emerald-50/40 focus-visible:outline-2 focus-visible:outline-emerald-600 dark:border-zinc-800 dark:bg-zinc-900 dark:hover:border-emerald-700 dark:hover:bg-emerald-950/30">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"><Icon className="h-5 w-5" aria-hidden /></span>
                  <span className="flex min-w-0 flex-col gap-1">
                    <span className="flex flex-wrap items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white">
                      {title}
                      <span className="rounded-full border border-slate-200 px-2 py-0.5 text-[11px] font-medium text-slate-600 dark:border-zinc-700 dark:text-zinc-400">{LEVEL_LABELS[levels[module]]}</span>
                    </span>
                    <span className="text-xs leading-relaxed text-slate-600 dark:text-zinc-400">{detail}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-slate-600 dark:text-zinc-400">Tu cuenta aún no tiene módulos asignados.</p>
        )}
        {archived > 0 && (
          <p role="status" className="flex items-start gap-2 text-xs leading-relaxed text-slate-600 dark:text-zinc-400">
            <Archive className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
            {archived === 1 ? 'Un cambio sin enviar quedó guardado' : `${archived} cambios sin enviar quedaron guardados`} en este equipo, de un módulo al que ya no tienes acceso. No se envían; vuelven si recuperas el acceso.
          </p>
        )}
      </div>
    </div>
  );
}
