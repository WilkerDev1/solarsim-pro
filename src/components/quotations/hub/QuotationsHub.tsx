import { useEffect, useMemo, useRef, useState } from 'react';
import { CloudRestrictionHint } from '../../../features/session/components/CloudRestrictionHint';
import { LayoutTemplate } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { canWrite } from '../../../../shared/permissions';
import type { QuotationCurrency } from '../../../../shared/quotations';
import { syncQuotationsOnOpen } from '../../../features/quotations/hubSync';
import { createAndOpenQuotation } from '../../../features/quotations/newQuotation';
import { useShellMode } from '../../../features/shell/useShellMode';
import { useSimulationStore } from '../../../store/useSimulationStore';
import { folderMoveTargets } from '../../../utils/folderConflicts';
import { hiddenFolderIdSet } from '../../../utils/folderVisibility';
import { localIsoDate } from '../../../utils/localDate';
import {
  QUOTATION_VIEWS, countQuotationsByView, filterQuotations, pendingPublishCount, quotationSyncIssue, revealQuotation, summarizeQuotations, viewShowing,
  type QuotationFilter, type QuotationView,
} from '../../../utils/quotationSummary';
import type { QuotationRecord } from '../../../types/quotation';
import { confirmAction } from '../../common/confirmAction';
import { ConvertProposalDialog } from '../convert/ConvertProposalDialog';
import { NewQuotationMenu } from './NewQuotationMenu';
import { QuotationDetailDock } from './QuotationDetailDock';
import { QuotationsKpis } from './QuotationsKpis';
import { QuotationsList } from './QuotationsList';
import { QuotationsFilterBar } from './QuotationsFilterBar';
import { QuotationsTreeSidebar } from './QuotationsTreeSidebar';

/**
 * Catálogo de cotizaciones: dock lateral (cotizaciones, equipo y carpetas), indicadores, lista con estado, búsqueda y
 * moneda, y dock de detalle (docs/QUOTATIONS.md#catálogo). Se sincroniza solo: al abrirse y con cada cambio.
 */
export function QuotationsHub() {
  const {
    quotations, quotationChanges, quotationDeletionQueue, quotationSyncFeedback, folders, folderChanges, sidebarTheme, syncSettings,
    openQuotation, moveQuotationToFolder, deleteQuotationRecord,
  } = useSimulationStore(useShallow((s) => ({
    quotations: s.quotations, quotationChanges: s.quotationChanges, quotationDeletionQueue: s.quotationDeletionQueue,
    quotationSyncFeedback: s.quotationSyncFeedback, folders: s.folders, folderChanges: s.folderChanges, sidebarTheme: s.sidebarTheme, syncSettings: s.syncSettings,
    openQuotation: s.openQuotation, moveQuotationToFolder: s.moveQuotationToFolder, deleteQuotationRecord: s.deleteQuotationRecord,
  })));
  const [view, setView] = useState<QuotationView>('all');
  const [folderId, setFolderId] = useState<string | null>(null);
  // Autor elegido en «Equipo» del dock lateral (`createdBy`); se suma a la carpeta.
  const [author, setAuthor] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [currency, setCurrency] = useState<'all' | QuotationCurrency>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const [bulkMessage, setBulkMessage] = useState<string | null>(null);
  const [headerMessage, setHeaderMessage] = useState<{ text: string; error: boolean } | null>(null);
  const [converting, setConverting] = useState(false);
  const newButton = useRef<HTMLButtonElement | null>(null);
  // Shell móvil: sin dock lateral (píldoras de carpetas arriba), tarjetas en lugar de la tabla y el detalle como pantalla modal.
  const mobile = useShellMode() === 'mobile';
  const [detailOpen, setDetailOpen] = useState(false);

  const today = localIsoDate();
  const user = syncSettings.currentUser;
  const readOnly = !canWrite(user);
  const online = !!user && !!syncSettings.authToken;

  // Sin botón «Sincronizar»: abrir el catálogo (o volver a montarlo al cambiar de cuenta) trae lo último del servidor una
  // vez; después sincronizan solas cada edición y el latido, el foco y la conexión de `App.tsx`. El resultado solo se ve
  // si queda algo por revisar (`quotationSyncFeedback`). En una microtarea: los efectos de App (padre) corren después de
  // este y, al recargar con el catálogo abierto, lanzan la sincronización global, que ya incluye las cotizaciones.
  useEffect(() => {
    queueMicrotask(() => { void syncQuotationsOnOpen(useSimulationStore.getState()); });
  }, []);
  const hiddenFolderIds = useMemo(() => hiddenFolderIdSet(folders), [folders]);
  const activeFolder = folderId ? folders.find((f) => f.id === folderId) ?? null : null;
  const scope = { folderId: activeFolder?.id ?? null, hiddenFolderIds, author };
  const counts = useMemo(() => countQuotationsByView(quotations, today, scope), [quotations, today, scope.folderId, hiddenFolderIds, author]);
  const kpis = useMemo(() => summarizeQuotations(quotations, today, scope), [quotations, today, scope.folderId, hiddenFolderIds, author]);
  const folderCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const q of quotations) if (q.folderId) map.set(q.folderId, (map.get(q.folderId) ?? 0) + 1);
    return map;
  }, [quotations]);
  const visible = useMemo(
    () => filterQuotations(quotations, { ...scope, view, query, currency, today }),
    [quotations, scope.folderId, hiddenFolderIds, author, view, query, currency, today],
  );
  // La selección es local: sin elección (o si deja de verse) el dock muestra la primera de la lista. En móvil el detalle
  // solo se abre al tocar una tarjeta y se cierra solo si la cotización deja de verse (p. ej. al eliminarla).
  const selected = mobile
    ? (detailOpen ? visible.find((q) => q.id === selectedId) ?? null : null)
    : visible.find((q) => q.id === selectedId) ?? visible[0] ?? null;
  const visibleChecked = useMemo(() => new Set(visible.filter((q) => checked.has(q.id)).map((q) => q.id)), [visible, checked]);
  const issueFor = (id: string) => quotationSyncIssue(id, { changes: quotationChanges, deletionQueue: quotationDeletionQueue, userId: user?.id, signedIn: !!user });
  const pendingCount = pendingPublishCount(quotationChanges, quotationDeletionQueue, user?.id);
  const title = QUOTATION_VIEWS.find((v) => v.id === view)?.title ?? 'Cotizaciones';

  const applyFilter = (next: QuotationFilter) => {
    setView(next.view);
    setQuery(next.query);
    setCurrency(next.currency);
    setAuthor(next.author ?? null);
    setFolderId(next.folderId);
  };
  /**
   * Selecciona `quotation` y la deja a la vista quitando solo los filtros que la esconden (`revealQuotation`): el estado
   * (a `fallbackView`), la búsqueda y la moneda, el autor y por último la carpeta. Desde el dock lateral, además, se
   * desplaza la lista hasta su fila.
   */
  const reveal = (quotation: QuotationRecord, fallbackView: QuotationView, scroll: boolean) => {
    applyFilter(revealQuotation(quotation, { ...scope, view, query, currency, today }, fallbackView));
    setSelectedId(quotation.id);
    setBulkMessage(null);
    if (mobile) setDetailOpen(true);
    else if (scroll) requestAnimationFrame(() => document.querySelector(`.qh-table tr[data-id="${CSS.escape(quotation.id)}"]`)?.scrollIntoView({ block: 'nearest' }));
  };
  /** La copia recién duplicada (un borrador) queda seleccionada y a la vista: si la vista activa no la contiene, Borradores. */
  const showDuplicate = (copy: QuotationRecord) => reveal(copy, viewShowing(copy, { ...scope, view, query, currency, today }), false);
  const selectFromSidebar = (id: string) => {
    const quotation = quotations.find((q) => q.id === id);
    if (quotation) reveal(quotation, 'all', true);
  };
  /** Arrastre a una carpeta (o fuera de ella) desde el dock lateral o la lista; un rechazo se explica en la cabecera. */
  const moveTo = (id: string, target: string | null) => {
    const result = moveQuotationToFolder(id, target);
    setHeaderMessage(result.ok ? null : { text: `Mover a carpeta: ${result.error}`, error: true });
  };
  const create = () => {
    setHeaderMessage(null);
    const result = createAndOpenQuotation();
    if (!result.ok) setHeaderMessage({ text: `Nueva cotización: ${result.error}`, error: true });
  };
  const bulkMove = (target: string | null) => {
    const failures: string[] = [];
    for (const id of visibleChecked) {
      const result = moveQuotationToFolder(id, target);
      if (!result.ok) failures.push(result.error);
    }
    const moved = visibleChecked.size - failures.length;
    setBulkMessage(failures.length ? `${moved} movida(s); ${failures.length} no se movieron: ${failures[0]}` : null);
    if (!failures.length) setChecked(new Set());
  };
  const bulkDelete = async () => {
    const ids = [...visibleChecked];
    if (!ids.length) return;
    if (!(await confirmAction({
      title: 'Eliminar cotizaciones',
      message: `¿Eliminar ${ids.length === 1 ? '1 cotización' : `${ids.length} cotizaciones`}? Se eliminan también en el servidor al sincronizar; sus números no se reutilizan.`,
      confirmLabel: 'Eliminar',
      tone: 'danger',
    }))) return;
    const failures: string[] = [];
    for (const id of ids) {
      const result = deleteQuotationRecord(id);
      if (!result.ok) failures.push(result.error);
    }
    setBulkMessage(failures.length ? `${ids.length - failures.length} eliminada(s); ${failures.length} no se eliminaron: ${failures[0]}` : null);
    setChecked(new Set());
  };
  const openDetail = (id: string) => { setSelectedId(id); if (mobile) setDetailOpen(true); };
  const closeDetail = () => {
    const id = selected?.id;
    setDetailOpen(false);
    // El foco vuelve a la tarjeta de la que salió el detalle.
    if (id) requestAnimationFrame(() => document.querySelector<HTMLElement>(`.qh-card[data-id="${CSS.escape(id)}"]`)?.focus());
  };
  const toggle = (id: string) => setChecked((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  return (
    <div className="quotations-hub" data-theme={sidebarTheme}>
      {!mobile && (
        <QuotationsTreeSidebar
          quotations={quotations}
          folders={folders}
          hiddenFolderIds={hiddenFolderIds}
          folderId={activeFolder?.id ?? null}
          author={author}
          selectedId={selected?.id ?? null}
          readOnly={readOnly}
          onShowAll={() => { setFolderId(null); setAuthor(null); setBulkMessage(null); }}
          onFolder={(next) => { setFolderId(next); setBulkMessage(null); }}
          onAuthor={(next) => { setAuthor(next); setBulkMessage(null); }}
          onSelect={selectFromSidebar}
          onOpen={openQuotation}
          onMove={moveTo}
        />
      )}
      <div className="qh-main" {...(mobile && selected ? { inert: '', 'aria-hidden': true } : {})}>
        <header className="qh-header">
          <div>
            <h1>{title}</h1>
            {mobile ? (
              // En móvil solo queda lo accionable: cambios por publicar (la carpeta activa ya se ve en su píldora).
              user && !quotationSyncFeedback && pendingCount > 0 && <p className="qh-header-sub"><span>{`${pendingCount} cambio(s) pendientes de publicar.`}</span></p>
            ) : (
              <p className="qh-header-sub">
                {activeFolder && <span>Carpeta «{activeFolder.name}» ·</span>}
                {author && <span>Autor: {author} ·</span>}
                {!user
                  ? <span>Guardadas en este equipo.</span>
                  : quotationSyncFeedback
                    ? <span>Sincronización pendiente de revisar.</span>
                    : <span>{pendingCount ? `${pendingCount} cambio(s) pendientes de publicar.` : 'Sin cambios pendientes de publicar.'}</span>}
              </p>
            )}
          </div>
          <div className="qh-header-actions">
            <button type="button" className="qh-btn qh-btn-lg" onClick={() => useSimulationStore.getState().openQuotationLibrary('templates')}>
              <LayoutTemplate className="h-4 w-4" aria-hidden="true" />{mobile ? 'Plantillas' : 'Plantillas y firmas'}
            </button>
            {!readOnly && <NewQuotationMenu triggerRef={newButton} onBlank={create} onFromProposal={() => { setHeaderMessage(null); setConverting(true); }} />}
            {converting && <ConvertProposalDialog returnFocus={newButton} onClose={() => setConverting(false)} />}
          </div>
        </header>
        {user && quotationSyncFeedback && <p className="qh-notice qh-notice-error" role="alert">{quotationSyncFeedback}</p>}
        {user && !online && <CloudRestrictionHint reason="reauth_required" action="publicar las cotizaciones" className="px-6 pt-2" />}
        {headerMessage && !(headerMessage.error && headerMessage.text === quotationSyncFeedback) && (
          <p className={`qh-notice ${headerMessage.error ? 'qh-notice-error' : ''}`} role={headerMessage.error ? 'alert' : 'status'}>{headerMessage.text}</p>
        )}

        {mobile && (
          <QuotationsFilterBar
            folders={folders}
            folderCounts={folderCounts}
            folderId={activeFolder?.id ?? null}
            onFolder={(next) => { setFolderId(next); setBulkMessage(null); }}
            author={author}
            onClearAuthor={() => { setAuthor(null); setBulkMessage(null); }}
          />
        )}
        <QuotationsKpis kpis={kpis} />
        {!mobile && <p className="qh-kpi-note">Importes en RD$: cada cotización se convierte con su propia tasa de cambio. Las vencidas son emitidas con la vigencia ya pasada.</p>}

        <div className="qh-workspace">
          <div className="qh-workspace-grid">
            <QuotationsList
              quotations={visible}
              totalCount={quotations.length}
              today={today}
              readOnly={readOnly}
              selectedId={selected?.id ?? null}
              checked={visibleChecked}
              folders={folderMoveTargets(folders, folderChanges)}
              query={query}
              currency={currency}
              view={view}
              counts={counts}
              bulkMessage={bulkMessage}
              issueFor={issueFor}
              onQuery={setQuery}
              onCurrency={setCurrency}
              onView={(next) => { setView(next); setBulkMessage(null); }}
              onSelect={openDetail}
              onOpen={openQuotation}
              onToggle={toggle}
              onToggleAll={(all) => setChecked(all ? new Set(visible.map((q) => q.id)) : new Set())}
              onBulkMove={bulkMove}
              onBulkDelete={() => void bulkDelete()}
              onCreate={readOnly ? undefined : create}
              onClearFilters={() => { setQuery(''); setCurrency('all'); setView('all'); setFolderId(null); setAuthor(null); }}
              mobile={mobile}
            />
            {mobile ? null : selected ? (
              <QuotationDetailDock key={selected.id} quotation={selected} today={today} readOnly={readOnly} onDuplicated={showDuplicate} />
            ) : (
              <aside className="qh-panel qh-dock" aria-label="Detalle de la cotización seleccionada">
                <p className="qh-dock-empty">{quotations.length ? 'Selecciona una cotización para ver su detalle.' : 'Aquí verás el detalle de la cotización seleccionada.'}</p>
              </aside>
            )}
          </div>
        </div>
      </div>
      {mobile && selected && (
        <QuotationDetailDock key={selected.id} quotation={selected} today={today} readOnly={readOnly} onDuplicated={showDuplicate} onClose={closeDetail} />
      )}
    </div>
  );
}
