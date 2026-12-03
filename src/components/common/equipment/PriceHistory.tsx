// Vista «Historial» del modal de ofertas (ADR 0006 §6). Alterna con la lista y el editor en el mismo cuerpo: nunca
// abre otro modal. El historial se pide al servidor al abrirse (paginado con «Cargar más») y se le suma lo pendiente
// del usuario actual; nada de esto se guarda localmente. Sin sesión no se muestra.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { restrictionText, sessionStatus } from '../../../features/session/cloudAccess';
import { ArrowLeft } from 'lucide-react';
import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { useShallow } from 'zustand/react/shallow';
import { priceHistoryStats, type GenericPriceInfo, type PriceCurrency, type PriceOffer } from '../../../../shared/equipmentPrices';
import { PRICE_RANGE_LABELS, PRICE_RANGE_PRESETS, type PriceHistoryFilter, type PriceRangePreset } from '../../../../shared/priceHistoryFilter';
import { statsInput } from '../../../../shared/agentTools/priceHistory';
import { useSimulationStore } from '../../../store/useSimulationStore';
import { canPriceEquipment, effectiveGenericPrice, priceFeatureActive } from '../../../store/slices/equipmentPriceSlice';
import { SyncService } from '../../../services/syncService';
import {
  PRICE_KIND_LABELS,
  PRICE_SOURCE_LABELS,
  applyFirstPage,
  currentHistoryGenericId,
  holdSettled,
  mergePriceHistory,
  revertCandidates,
  settledRows,
  voidHistoryRecord,
  type PriceHistoryRecord,
} from '../../../features/equipmentPrices/priceHistory';
import {
  DEFAULT_HISTORY_FILTER_STATE,
  buildPriceChart,
  filterHistoryRows,
  historyFilter,
  historySupplierOptions,
  seriesColor,
  type HistoryFilterState,
} from '../../../features/equipmentPrices/priceChart';
import { InfoTip } from '../../simulator/params/ui/InfoTip';
import type { SolarEquipmentItem } from '../../../types/equipment';
import { confirmAction } from '../confirmAction';
import { formatGenericDate, formatGenericUSD } from './GenericPrice';

const PAGE_SIZE = 100;
const MONTHS = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
export type PriceHistoryStatus = 'loading' | 'ready' | 'offline' | 'unsupported' | 'error';

const formatChange = (value: number | null) =>
  value === null ? 'sin dato' : `${value > 0 ? '+' : ''}${value.toLocaleString('es-DO', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} %`;
const formatAmount = (value: number) => value.toLocaleString('es-DO', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const shortDate = (time: number) => new Date(time).toLocaleDateString('es-DO', { month: 'short', year: '2-digit' });

/** Proveedor o propuesta de un registro; una propuesta que la API ya no resuelve es «Propuesta eliminada». */
function provenance(row: PriceHistoryRecord): string {
  if (row.source === 'proposal' || row.projectId) {
    const label = [row.projectCode, row.projectName].filter(Boolean).join(' · ');
    if (label) return label;
    return row.projectId ? 'Propuesta eliminada' : '—';
  }
  return row.supplierName || '—';
}

function rowStatus(row: PriceHistoryRecord, currentId: string | undefined): string {
  if (row.voidedAt) return `Anulado ${formatGenericDate(row.voidedAt)}`.trim();
  if (row.voidPending) return 'Anulación pendiente de sincronizar';
  const base = row.kind === 'generic' && row.id === currentId ? 'Genérico vigente' : 'Activo';
  return row.pendingSync ? `${base} · pendiente de sincronizar` : base;
}

const formatDOP = (value: number) => `RD$ ${value.toLocaleString('es-DO', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const formatIn = (currency: PriceCurrency) => (currency === 'DOP' ? formatDOP : formatGenericUSD);
const CHART_TIP =
  'Una línea por proveedor y el precio genérico en ámbar (escalón: vale lo mismo hasta el siguiente cambio). El punto de hoy de cada proveedor es su oferta vigente; los registros anulados no se dibujan.';

function PriceChart({ rows, palette, filter, offers, currentGeneric, now, dark }: {
  rows: PriceHistoryRecord[]; palette: readonly string[]; filter: PriceHistoryFilter; offers: readonly PriceOffer[]; currentGeneric: GenericPriceInfo | null; now: Date; dark: boolean;
}) {
  const chart = buildPriceChart({ rows, offers, filter, now, currentGeneric, palette });
  if (!chart.points.length) return null;
  const format = formatIn(chart.currency);
  const first = formatGenericDate(new Date(chart.points[0].time).toISOString());
  const last = formatGenericDate(new Date(chart.points[chart.points.length - 1].time).toISOString());
  const names = chart.series.map((entry) => entry.label).join(', ');
  const drawn = rows.filter((row) => !row.voidedAt && !row.voidPending && row.priceUSD > 0).length;
  const summary = `Precio en el tiempo: ${drawn} registros en ${chart.currency === 'DOP' ? 'RD$' : 'US$'} desde ${first} hasta ${last}; líneas: ${names}${currentGeneric ? `; precio genérico vigente ${formatGenericUSD(currentGeneric.priceUSD)}` : '; sin precio genérico'}. Resumen mensual y tabla de registros disponibles debajo.`;
  const colors = chart.series.map((entry, index) => seriesColor(entry, index, dark));
  return (
    <div className="offers-history-chart-block">
      <p className="offers-history-label offers-history-chart-title">
        Precio en el tiempo · {chart.currency === 'DOP' ? 'RD$' : 'US$'} <InfoTip text={CHART_TIP} label="Cómo leer la gráfica" />
      </p>
      <div className="offers-history-chart" role="img" aria-label={summary}>
        <ResponsiveContainer width="100%" height={240}>
          <LineChart data={chart.points} margin={{ top: 10, right: 8, left: 0, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" vertical={false} stroke={dark ? '#363b43' : '#dce2e8'} />
            <XAxis
              dataKey="time" type="number" scale="time" domain={['dataMin', 'dataMax']} tickFormatter={shortDate}
              tick={{ fontSize: 11, fill: dark ? '#abb4c0' : '#536174' }} axisLine={false} tickLine={false}
            />
            <YAxis
              width={64} tick={{ fontSize: 11, fill: dark ? '#abb4c0' : '#536174' }} axisLine={false} tickLine={false}
              domain={[(min: number) => Math.max(0, Math.floor(min * 0.97)), (max: number) => Math.ceil(max * 1.03)]}
            />
            <Tooltip
              labelFormatter={(value) => formatGenericDate(new Date(Number(value)).toISOString())}
              formatter={(value) => format(Number(value))}
              contentStyle={{ background: dark ? '#1c1f23' : '#fff', borderColor: dark ? '#363b43' : '#dce2e8', color: dark ? '#f1f3f5' : '#182230', fontSize: 12 }}
            />
            <Legend wrapperStyle={{ fontSize: 12 }} />
            {chart.series.map((entry, index) => (
              <Line
                key={entry.key} dataKey={entry.key} name={entry.label} stroke={colors[index]} strokeWidth={entry.type === 'generic' ? 2.5 : 2}
                strokeDasharray={entry.type === 'other' ? '4 3' : undefined} type={entry.step ? 'stepAfter' : 'linear'} connectNulls
                dot={entry.step ? false : { r: 3, strokeDasharray: '' }} isAnimationActive={false}
              />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

const TYPE_OPTIONS: [HistoryFilterState['type'], string][] = [['all', 'Todos'], ['supplier', 'Proveedor'], ['generic', 'Genérico']];
const CURRENCY_OPTIONS: [HistoryFilterState['currency'], string][] = [['all', 'Todo en USD'], ['USD', 'Cotizado en USD'], ['DOP', 'Cotizado en RD$']];

/** Barra de filtros (controlada): rango, tipo de precio, proveedores y moneda. */
export function PriceHistoryFilters({ value, supplierOptions, onChange }: { value: HistoryFilterState; supplierOptions: readonly string[]; onChange: (next: HistoryFilterState) => void }) {
  const set = (patch: Partial<HistoryFilterState>) => onChange({ ...value, ...patch });
  const toggleSupplier = (name: string) =>
    set({ suppliers: value.suppliers.includes(name) ? value.suppliers.filter((entry) => entry !== name) : [...value.suppliers, name] });
  return (
    <div className="offers-history-filters" data-history-filters>
      <label className="offers-history-field">
        <span>Periodo</span>
        <select value={value.preset} onChange={(event) => set({ preset: event.target.value as PriceRangePreset })}>
          {PRICE_RANGE_PRESETS.map((preset) => <option key={preset} value={preset}>{PRICE_RANGE_LABELS[preset]}</option>)}
        </select>
      </label>
      {value.preset === 'custom' && (
        <>
          <label className="offers-history-field">
            <span>Desde</span>
            <input type="date" value={value.customFrom} min="2020-01-01" onChange={(event) => set({ customFrom: event.target.value })} />
          </label>
          <label className="offers-history-field">
            <span>Hasta</span>
            <input type="date" value={value.customTo} min="2020-01-01" onChange={(event) => set({ customTo: event.target.value })} />
          </label>
        </>
      )}
      <fieldset className="offers-history-field offers-history-segmented">
        <legend>Tipo de precio</legend>
        <div role="radiogroup" aria-label="Tipo de precio">
          {TYPE_OPTIONS.map(([type, label]) => (
            <button key={type} type="button" role="radio" aria-checked={value.type === type} data-active={value.type === type ? 'true' : undefined} onClick={() => set({ type })}>
              {label}
            </button>
          ))}
        </div>
      </fieldset>
      <label className="offers-history-field">
        <span>Moneda</span>
        <select value={value.currency} onChange={(event) => set({ currency: event.target.value as HistoryFilterState['currency'] })}>
          {CURRENCY_OPTIONS.map(([currency, label]) => <option key={currency} value={currency}>{label}</option>)}
        </select>
      </label>
      {value.type !== 'generic' && supplierOptions.length > 0 && (
        <fieldset className="offers-history-suppliers">
          <legend>Proveedores {value.suppliers.length ? `(${value.suppliers.length})` : '(todos)'}</legend>
          {supplierOptions.map((name) => (
            <label key={name} className="offers-history-chip">
              <input type="checkbox" value={name} checked={value.suppliers.includes(name)} onChange={() => toggleSupplier(name)} />
              {name}
            </label>
          ))}
          {value.suppliers.length > 0 && (
            <button type="button" className="offers-link" onClick={() => set({ suppliers: [] })}>Todos</button>
          )}
        </fieldset>
      )}
    </div>
  );
}

export interface PriceHistoryContentProps {
  rows: PriceHistoryRecord[];
  /** Genérico vigente (la vista pasa el de `effectiveGenericPrice`, como la cabecera). */
  currentId?: string;
  status: PriceHistoryStatus;
  message?: string;
  hasMore: boolean;
  loadingMore?: boolean;
  /** Fallo de «Cargar más»: se muestra junto al botón, que sigue disponible. */
  loadMoreError?: string;
  canVoid: boolean;
  onVoid: (row: PriceHistoryRecord) => void;
  onLoadMore: () => void;
  now?: Date;
  dark?: boolean;
  /** Filtro de la barra: tabla, resumen y gráfica muestran lo mismo. */
  filter?: PriceHistoryFilter;
  /** Ofertas vigentes del equipo (cierran la línea de cada proveedor hoy). */
  offers?: readonly PriceOffer[];
  /** Genérico vigente de la cabecera. */
  currentGeneric?: GenericPriceInfo | null;
  /** Proveedores de todo el historial (API): fijan el color de cada línea aunque el filtro los oculte. */
  suppliers?: readonly string[];
}

/** Contenido de la vista (sin efectos): gráfico, variación, resumen por mes del año y tabla de registros. */
export function PriceHistoryContent({ rows: allRows, currentId: currentIdProp, status, message, hasMore, loadingMore = false, loadMoreError, canVoid, onVoid, onLoadMore, now = new Date(), dark = false, filter = {}, offers = [], currentGeneric = null, suppliers = [] }: PriceHistoryContentProps) {
  const filtered = Object.keys(filter).length > 0;
  const rows = filtered ? filterHistoryRows(allRows, filter) : allRows;
  const stats = priceHistoryStats(statsInput(rows), now);
  const fallbackId = currentHistoryGenericId(allRows);
  // The known current generic wins even when the filter leaves its row out; a voided (or void-pending) one falls back.
  const knownVoided = !!currentIdProp && allRows.some((row) => row.id === currentIdProp && (row.voidedAt || row.voidPending));
  const currentId = currentIdProp && !knownVoided ? currentIdProp : fallbackId;
  const palette = historySupplierOptions(suppliers, allRows, offers);
  // Only the generic price: the monthly figures (seen prices) would be empty, so they are not shown.
  const genericOnly = filter.types?.length === 1 && filter.types[0] === 'generic';
  const generic = currentGeneric ?? (() => {
    const row = allRows.find((entry) => entry.id === currentId);
    return row ? { priceUSD: row.priceUSD, observedAt: row.observedAt, observationId: row.id } : null;
  })();
  // With older pages still on the server, figures cover only the loaded records: say so, never claim a start date.
  const partial = hasMore ? ' (registros cargados)' : '';
  const note =
    status === 'loading' ? 'Cargando historial…'
      : status === 'offline' ? (message ?? 'Sin conexión con el servidor: solo se muestra lo pendiente de sincronizar.')
        : status === 'unsupported' ? 'El historial de precios no está disponible en este servidor.'
          : status === 'error' ? `No se pudo cargar el historial${message ? `: ${message}` : '.'}`
            : null;
  return (
    <div className="offers-history" data-price-history>
      {note && <p className="offers-history-note" role="status">{note}</p>}
      {status === 'ready' && !allRows.length && !filtered && (
        <p className="offers-history-note">Aún no hay registros de precio para este equipo. El historial empieza con el primer precio registrado.</p>
      )}
      {status === 'ready' && !rows.length && filtered && <p className="offers-history-note">Ningún registro coincide con los filtros.</p>}
      {rows.length === 0 && <PriceChart rows={rows} palette={palette} filter={filter} offers={offers} currentGeneric={generic} now={now} dark={dark} />}
      {rows.length > 0 && (
        <>
          {stats.firstObservedAt && (
            <p className="offers-history-note">
              {hasMore ? `Registros cargados desde ${formatGenericDate(stats.firstObservedAt)}.` : filtered ? `Registros que coinciden desde el ${formatGenericDate(stats.firstObservedAt)}.` : `El historial empieza el ${formatGenericDate(stats.firstObservedAt)}.`}
            </p>
          )}
          <PriceChart rows={rows} palette={palette} filter={filter} offers={offers} currentGeneric={generic} now={now} dark={dark} />
          {!genericOnly && (<>
          <p className="offers-history-change">
            <span className="offers-history-label">Variación del promedio mensual{partial}</span>
            {([['3 meses', stats.change.m3], ['6 meses', stats.change.m6], ['12 meses', stats.change.m12]] as const).map(([label, value]) => (
              <span key={label} className="offers-history-change-item">
                <span>{label}</span> <strong className="offers-history-num">{formatChange(value)}</strong>
              </span>
            ))}
          </p>
          <div className="offers-history-scroll">
            <table data-history-months>
              <caption>Por mes del año (todos los años): precios vistos con importe mayor que cero, en US${partial}</caption>
              <thead>
                <tr><th scope="col">Mes</th><th scope="col">Promedio</th><th scope="col">Mínimo</th><th scope="col">Máximo</th><th scope="col">Registros</th></tr>
              </thead>
              <tbody>
                {stats.byCalendarMonth.map((month) => (
                  <tr key={month.month}>
                    <th scope="row">{MONTHS[month.month - 1]}</th>
                    {month.count ? (
                      <>
                        <td>{formatGenericUSD(month.avg as number)}</td>
                        <td>{formatGenericUSD(month.min as number)}</td>
                        <td>{formatGenericUSD(month.max as number)}</td>
                        <td>{month.count}</td>
                      </>
                    ) : (
                      <><td></td><td></td><td></td><td></td></>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          </>)}
          <div className="offers-history-scroll">
            <table data-history-records>
              <caption>Registros</caption>
              <thead>
                <tr>
                  <th scope="col">Fecha</th><th scope="col">Precio</th><th scope="col">Tipo · fuente</th><th scope="col">Proveedor o propuesta</th>
                  <th scope="col">Autor</th><th scope="col">Estado</th>{canVoid && <th scope="col"><span className="sr-only">Acciones</span></th>}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id} data-voided={row.voidedAt || row.voidPending ? 'true' : undefined}>
                    <td>{formatGenericDate(row.observedAt)}</td>
                    <td className="offers-history-num">
                      {formatGenericUSD(row.priceUSD)}
                      {row.originalCurrency && row.originalPrice !== undefined && (
                        <small>{row.originalCurrency} {formatAmount(row.originalPrice)}</small>
                      )}
                    </td>
                    <td>{PRICE_KIND_LABELS[row.kind]}<small>{PRICE_SOURCE_LABELS[row.source]}</small></td>
                    <td>{provenance(row)}</td>
                    <td>{row.createdByName || '—'}</td>
                    <td>{rowStatus(row, currentId)}</td>
                    {canVoid && (
                      <td>
                        {!row.voidedAt && !row.voidPending && (
                          <button type="button" className="offers-link" aria-label={`Anular registro de ${formatGenericUSD(row.priceUSD)} del ${formatGenericDate(row.observedAt)}`} onClick={() => onVoid(row)}>
                            Anular
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {hasMore && (
        <div className="offers-history-more-row">
          <button type="button" className="supplier-button offers-history-more" disabled={loadingMore} onClick={onLoadMore}>
            {loadingMore ? 'Cargando…' : 'Cargar más'}
          </button>
          {loadMoreError && !loadingMore && (
            <span className="offers-history-note" role="status">No se pudieron cargar más registros: {loadMoreError}</span>
          )}
        </div>
      )}
    </div>
  );
}

/** Contenedor: carga bajo demanda, fusión con lo pendiente y anulación con confirmación (solo escritores). */
export function PriceHistoryView({ item, onBack }: { item: SolarEquipmentItem; onBack?: () => void }) {
  const { active, serverUrl, authToken, pricePending, genericPrices, syncSettings, projects, dark, canVoid } = useSimulationStore(
    useShallow((s) => ({
      active: priceFeatureActive(s), serverUrl: s.syncSettings.serverUrl, authToken: s.syncSettings.authToken, pricePending: s.pricePending, genericPrices: s.genericPrices,
      syncSettings: s.syncSettings, projects: s.projects, dark: s.sidebarTheme === 'dark', canVoid: canPriceEquipment(s, item),
    })),
  );
  const [filterState, setFilterState] = useState<HistoryFilterState>(DEFAULT_HISTORY_FILTER_STATE);
  // Relative ranges count back from the moment the filter is chosen (not on every render: that would refetch forever).
  const filter = useMemo(() => historyFilter(filterState, new Date()), [filterState]);
  const filterKey = JSON.stringify(filter);
  const [serverSuppliers, setServerSuppliers] = useState<string[]>([]);
  const requestId = useRef(0);
  const [server, setServer] = useState<PriceHistoryRecord[]>([]);
  const [status, setStatus] = useState<PriceHistoryStatus>(authToken ? 'loading' : 'offline');
  const [message, setMessage] = useState<string | undefined>();
  const [nextBefore, setNextBefore] = useState<number | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState<string | undefined>();
  // Rows that left the pending queue while the view is open: held as they were until the server page confirms them.
  const [held, setHeld] = useState<PriceHistoryRecord[]>([]);
  const previousRows = useRef<PriceHistoryRecord[]>([]);
  const mounted = useRef(true);
  // StrictMode monta, desmonta y vuelve a montar en desarrollo: el efecto debe volver a marcar el montaje.
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const load = useCallback(async (before: number | null) => {
    if (!authToken) {
      // Sin token no es «sin conexión»: se dice la causa real (sesión expirada o modo local).
      const { syncSettings: sync } = useSimulationStore.getState();
      setMessage(`${restrictionText(sessionStatus(sync) === 'reauth_required' ? 'reauth_required' : 'signed_out', 'ver el historial del servidor').message} Solo se muestra lo pendiente de sincronizar.`);
      setStatus('offline');
      return;
    }
    if (before !== null) {
      setLoadingMore(true);
      setLoadMoreError(undefined);
    } else setStatus('loading');
    const request = ++requestId.current;
    const result = await SyncService.fetchPriceHistory(serverUrl, authToken, item.id, { limit: PAGE_SIZE, before, filter });
    // A newer request (another filter) wins: a late answer for an old filter never replaces it.
    if (!mounted.current || request !== requestId.current) return;
    setLoadingMore(false);
    if (result.status === 'unsupported') return setStatus('unsupported');
    if (result.status === 'error') {
      // A failed «Cargar más» keeps the loaded rows and the button, so the user can retry.
      if (before !== null) return setLoadMoreError(result.error || 'error de conexión');
      setMessage(result.error);
      return setStatus('error');
    }
    setServer((rows) => {
      const seen = new Set(rows.map((row) => row.id));
      return [...(before === null ? [] : rows), ...result.observations.filter((row) => before === null || !seen.has(row.id))];
    });
    if (result.suppliers) setServerSuppliers(result.suppliers);
    setNextBefore(result.nextBefore);
    setMessage(undefined);
    setStatus('ready');
    // filterKey stands for filter (same value, stable identity).
  }, [authToken, serverUrl, item.id, filterKey]);

  useEffect(() => {
    void load(null);
  }, [load]);

  // Refetch the first page (older loaded pages stay) once queued rows of this equipment are acknowledged.
  const refresh = useCallback(async (settling: PriceHistoryRecord[]) => {
    const ids = new Set(settling.map((row) => row.id));
    const release = () => setHeld((rows) => rows.filter((row) => !ids.has(row.id)));
    if (!authToken) return release();
    const request = requestId.current;
    const result = await SyncService.fetchPriceHistory(serverUrl, authToken, item.id, { limit: PAGE_SIZE, before: null, filter });
    if (!mounted.current) return;
    // A filter change since then started a newer first-page load after the queue settled: it carries the server truth.
    if (request !== requestId.current) return release();
    if (result.status !== 'ok') return; // unconfirmed: the held rows keep saying «pendiente de sincronizar»
    setServer((rows) => applyFirstPage(rows, result.observations));
    release();
  }, [authToken, serverUrl, item.id, filterKey]);

  const merged = active ? mergePriceHistory(server, { syncSettings, pricePending }, item.id) : [];
  const flaggedKey = merged.filter((row) => row.pendingSync || row.voidPending).map((row) => `${row.id}:${row.pendingSync ? 'p' : 'v'}`).join(',');
  useEffect(() => {
    const settling = settledRows(previousRows.current, merged);
    previousRows.current = merged.filter((row) => row.pendingSync || row.voidPending);
    if (!settling.length) return;
    setHeld((rows) => [...rows.filter((row) => !settling.some((s) => s.id === row.id)), ...settling]);
    void refresh(settling);
    // merged is derived from the keyed inputs; the key captures every change that matters here.
  }, [flaggedKey, refresh]);

  if (!active) return null;
  // Pending proposal records carry no server-resolved name yet: take it from the local proposal while it exists.
  const rows = holdSettled(merged, held).map((row) => {
    if (!row.pendingSync || !row.projectId) return row;
    const project = projects.find((p) => p.id === row.projectId && !p.isDeleted);
    return project ? { ...row, projectName: project.client.name, projectCode: project.client.projectId } : { ...row, projectName: null, projectCode: null };
  });
  const voidRow = async (row: PriceHistoryRecord) => {
    const current = effectiveGenericPrice(useSimulationStore.getState(), item.id)?.observationId === row.id;
    const confirmed = await confirmAction({
      title: 'Anular registro de precio',
      message: current
        ? `¿Anular el precio genérico vigente ${formatGenericUSD(row.priceUSD)}? Vuelve el anterior, si lo hay. Las propuestas existentes no cambian.`
        : `¿Anular el registro de ${formatGenericUSD(row.priceUSD)} del ${formatGenericDate(row.observedAt)}? Deja de contar en el historial; no se borra.`,
      confirmLabel: 'Anular',
      tone: current ? 'danger' : 'default',
    });
    if (confirmed) voidHistoryRecord(item.id, row.id, revertCandidates(rows, filter));
  };
  const currentGeneric = effectiveGenericPrice({ syncSettings, genericPrices, pricePending }, item.id);
  const currentId = currentGeneric?.observationId;
  const offers = item.supplierPrices ?? [];
  const supplierOptions = historySupplierOptions(serverSuppliers, rows, offers);
  return (
    <section aria-labelledby="price-history-title">
      {onBack && (
        <button type="button" className="offers-back" onClick={onBack}>
          <ArrowLeft size={15} />
          Volver a ofertas
        </button>
      )}
      <h3 id="price-history-title" className={onBack ? undefined : 'sr-only'}>Historial de precios</h3>
      <PriceHistoryFilters value={filterState} supplierOptions={supplierOptions} onChange={setFilterState} />
      <PriceHistoryContent
        filter={filter} offers={offers} currentGeneric={currentGeneric} suppliers={serverSuppliers}
        rows={rows} currentId={currentId} status={status} message={message} hasMore={status === 'ready' && nextBefore !== null} loadingMore={loadingMore} loadMoreError={loadMoreError}
        canVoid={canVoid} onVoid={(row) => void voidRow(row)} onLoadMore={() => void load(nextBefore)} dark={dark}
      />
    </section>
  );
}
