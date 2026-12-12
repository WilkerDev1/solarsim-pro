import React, { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { Loader2 } from 'lucide-react';
import { useSimulationStore } from '../../../store/useSimulationStore';
import { currentLocalImportOffer, shouldOfferLocalImport } from '../../../store/slices/localImportSlice';
import { getWriterLockStatus, subscribeWriterLock } from '../../../platform/webStorageGuard';
import { isWriterRole } from '../../../../shared/permissions';
import { InfoTip } from '../../../components/simulator/params/ui/InfoTip';
import { canRunBootstrapInTab } from '../accessGate';
import { downloadLocalBackup } from '../localWorkspaceBackup';
import { COPIED_WITH_TEXT, importResultText, localItemsText, offerSubject, QUOTATIONS_TEXT, type LocalImportSummary } from '../localImportText';
import { mutedText, primarySmallClass, secondaryClass, useOnline } from './gateUi';

type Stage = 'offer' | 'reader' | 'importing' | 'done';

/** Contenido del diálogo (presentación pura; lo usan el diálogo y las pruebas). */
export const LocalImportView: React.FC<{
  stage: Stage;
  offer: LocalImportSummary;
  error: string | null;
  /** Cuándo suben las copias (etapa `done`). */
  when?: 'now' | 'online' | 'manual';
  onImport: () => void;
  onDecline: () => void;
  onExport: () => void;
  onClose: () => void;
  titleId?: string;
}> = ({ stage, offer, error, when = 'now', onImport, onDecline, onExport, onClose, titleId }) => {
  const title = useRef<HTMLHeadingElement>(null);
  const previous = useRef(stage);
  // El foco sigue al contenido: el botón pulsado desaparece al terminar.
  useEffect(() => { if (stage === 'done' && previous.current !== 'done') title.current?.focus(); previous.current = stage; }, [stage]);
  const heading = (text: string) => <h2 id={titleId} ref={title} tabIndex={-1} className="m-0 text-base font-semibold leading-snug focus:outline-none">{text}</h2>;
  const exportLink = (
    <button type="button" onClick={onExport} className={`inline-flex min-h-[44px] items-center self-center rounded-lg text-[13px] font-medium underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#087b58] sm:min-h-[32px] ${mutedText}`}>Exportar copia (.json)</button>
  );
  if (stage === 'reader') return (
    <>
      {heading(`Tienes ${offerSubject(offer)} en este equipo`)}
      <p className={`m-0 mt-1.5 text-sm leading-relaxed ${mutedText}`}>Es trabajo guardado sin cuenta. La tuya es de solo lectura y no puede importarlo a Electsun: sigue archivado aquí hasta que entre en este equipo una cuenta que pueda editar.</p>
      <div className="mt-5 flex flex-col gap-2">
        <button type="button" onClick={onClose} className={primarySmallClass}>Entendido</button>
        {exportLink}
      </div>
    </>
  );
  if (stage === 'done') return (
    <div role="status">
      {heading(importResultText(offer))}
      <p className={`m-0 mt-1.5 text-sm leading-relaxed ${mutedText}`}>
        {when === 'now' ? 'Sincronizando con Electsun.' : when === 'online' ? 'Pendiente de subir a Electsun cuando vuelva la conexión.' : 'Pendiente de subir a Electsun cuando sincronices.'}
        {offer.alreadyThere > 0 && ` ${offer.alreadyThere === 1 ? '1 ya estaba' : `${offer.alreadyThere} ya estaban`} en Electsun y no ${offer.alreadyThere === 1 ? 'se tocó' : 'se tocaron'}.`}
      </p>
      <div className="mt-5 flex justify-end"><button type="button" onClick={onClose} className={primarySmallClass}>Listo</button></div>
    </div>
  );
  const busy = stage === 'importing';
  const rows: [string, number, string?][] = [['Propuestas', offer.projects, COPIED_WITH_TEXT], ['Cotizaciones', offer.quotations, QUOTATIONS_TEXT], ['Clientes', offer.clients]];
  return (
    <>
      {heading(`Importar ${offerSubject(offer)} a Electsun`)}
      <p className={`m-0 mt-1.5 text-sm leading-relaxed ${mutedText}`}>Es trabajo guardado en este equipo sin cuenta. Al importarlo se copia a tu nombre y lo ve el resto del equipo.</p>
      <dl className="m-0 mt-4 border-y border-[#e6eaef] py-1 text-[13px] dark:border-[#2c3138]">
        {rows.filter(([, count]) => count > 0).map(([label, count, tip]) => (
          <div key={label} className="flex min-h-[32px] items-center justify-between gap-3">
            <dt className="flex items-center gap-1">{label}{tip && <InfoTip text={tip} label={`Qué se copia con ${label.toLowerCase()}`} />}</dt>
            <dd className="m-0 font-medium tabular-nums">{count}</dd>
          </div>
        ))}
      </dl>
      <p className={`m-0 mt-3 text-[13px] leading-relaxed ${mutedText}`}>El original queda archivado aquí. Si no importas ahora, sigue en Ajustes → Respaldo y exportación.</p>
      {error && <p role="alert" className="m-0 mt-3 text-[13px] text-[#b42335] dark:text-[#ff9aaa]">{error}</p>}
      <div className="mt-5 flex flex-col gap-2">
        <button type="button" onClick={onImport} disabled={busy} aria-busy={busy || undefined} className={primarySmallClass}>
          {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
          {busy ? 'Importando…' : `Importar ${localItemsText(offer)}`}
        </button>
        <button type="button" onClick={onDecline} disabled={busy} className={`${secondaryClass} disabled:opacity-60`}>No importar</button>
        {exportLink}
      </div>
    </>
  );
};

/** Oferta única por instalación de lo guardado sin cuenta. La monta PlatformShell con la app abierta. */
export const LocalImportDialog: React.FC = () => {
  const writer = useSyncExternalStore(subscribeWriterLock, getWriterLockStatus, getWriterLockStatus);
  const offered = useSimulationStore(shouldOfferLocalImport);
  // Al importar deja de ofrecerse, pero el resultado sigue en pantalla hasta cerrarlo.
  const [open, setOpen] = useState(false);
  const show = open || (offered && canRunBootstrapInTab(writer));
  useEffect(() => { if (show && !open) setOpen(true); }, [show, open]);
  const signedIn = useSimulationStore((s) => !!s.syncSettings.currentUser);
  useEffect(() => { if (!signedIn) setOpen(false); }, [signedIn]);
  return show && signedIn ? <OpenLocalImportDialog onClose={() => setOpen(false)} /> : null;
};

const OpenLocalImportDialog: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const store = useSimulationStore(useShallow((s) => ({
    role: s.syncSettings.currentUser?.role, autoSync: s.syncSettings.autoSyncEnabled, isDark: s.sidebarTheme === 'dark',
    importLocalProposals: s.importLocalProposals, declineLocalImport: s.declineLocalImport, acknowledgeReaderLocalImport: s.acknowledgeReaderLocalImport,
  })));
  const online = useOnline();
  const [offer, setOffer] = useState<LocalImportSummary>(() => currentLocalImportOffer(useSimulationStore.getState()));
  const [stage, setStage] = useState<Stage>(store.role && isWriterRole(store.role) ? 'offer' : 'reader');
  const [error, setError] = useState<string | null>(null);
  const titleId = useId();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = ref.current;
    if (element && !element.open) element.showModal?.();
    return () => { if (element?.open) element.close(); };
  }, []);
  const runImport = async () => {
    setStage('importing');
    setError(null);
    const result = await store.importLocalProposals();
    if (!result.ok) { setError(result.error); setStage('offer'); return; }
    setOffer(result);
    setStage('done');
  };
  const leave = () => {
    if (stage === 'importing') return;
    if (stage === 'offer') store.declineLocalImport();
    if (stage === 'reader') store.acknowledgeReaderLocalImport();
    onClose();
  };
  return (
    <dialog
      ref={ref}
      aria-modal="true"
      aria-labelledby={titleId}
      data-testid="local-import-dialog"
      onCancel={(event) => { event.preventDefault(); leave(); }}
      onKeyDown={(event) => event.stopPropagation()}
      className={`${store.isDark ? 'dark ' : ''}m-auto w-[calc(100%-2rem)] max-w-md rounded-xl border border-[#dce2e8] bg-white p-6 text-[#182230] shadow-2xl backdrop:bg-black/50 dark:border-[#363b43] dark:bg-[#1c1f23] dark:text-[#f1f3f5]`}
    >
      <LocalImportView
        titleId={titleId} stage={stage} offer={offer} error={error} when={!online ? 'online' : store.autoSync ? 'now' : 'manual'}
        onImport={() => void runImport()} onDecline={leave} onClose={leave}
        onExport={() => downloadLocalBackup(useSimulationStore.getState())}
      />
    </dialog>
  );
};
