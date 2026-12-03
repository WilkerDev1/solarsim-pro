// Precio genérico de equipos en el catálogo (ADR 0006 §4–§5): sugerencia de la Regla 1 y tarjeta de la ventana de
// precios. Sin sesión (modo local) nada de esto se muestra.
import { useState } from 'react';
import { X } from 'lucide-react';
import { useSimulationStore } from '../../../store/useSimulationStore';
import { useShallow } from 'zustand/react/shallow';
import { acceptGenericSuggestion, canPriceEquipment, effectiveGenericPrice, priceFeatureActive, type GenericSuggestion } from '../../../store/slices/equipmentPriceSlice';
import type { SolarEquipmentItem } from '../../../types/equipment';
import type { GenericPriceInfo } from '../../../../shared/equipmentPrices';
import { confirmAction } from '../confirmAction';
import { InfoTip } from '../../simulator/params/ui/InfoTip';

import { formatGenericDate, formatGenericUSD } from './genericPriceFormat';
export { formatGenericDate, formatGenericUSD };

/** Precio genérico efectivo de un equipo, o `undefined` sin sesión (la función está apagada). */
export function useGenericPrice(equipmentId: string | undefined): { active: boolean; generic: GenericPriceInfo | null } {
  // Primitive fields only: the selector must return equal snapshots while nothing changed.
  const { active, priceUSD, observedAt, observationId } = useSimulationStore(
    useShallow((s) => {
      const generic = equipmentId && priceFeatureActive(s) ? effectiveGenericPrice(s, equipmentId) : null;
      return { active: !!equipmentId && priceFeatureActive(s), priceUSD: generic?.priceUSD, observedAt: generic?.observedAt, observationId: generic?.observationId };
    }),
  );
  return { active, generic: priceUSD !== undefined && observedAt && observationId ? { priceUSD, observedAt, observationId } : null };
}

/**
 * Regla 1: línea compacta en el área de mensajes de la pantalla tras guardar una oferta. «Usar»/«Cambiar» fija el
 * genérico con un registro `generic` derivado del registro de la oferta; nada bloquea ni se repite.
 */
export function GenericPriceSuggestion({ suggestion, onDismiss }: { suggestion: GenericSuggestion; onDismiss: () => void }) {
  const [done, setDone] = useState<string | null>(null);
  const accept = () => {
    const id = acceptGenericSuggestion(useSimulationStore.getState(), suggestion);
    setDone(id ? `Precio genérico: ${formatGenericUSD(suggestion.priceUSD)}` : 'No se pudo fijar el precio genérico. Revisa tus permisos.');
  };
  return (
    <p role="status" data-generic-suggestion className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-600 dark:text-zinc-400">
      {done ?? (
        <>
          <span>
            Oferta guardada · {suggestion.decision === 'assign' ? 'Sin precio genérico' : `Genérico ${formatGenericUSD(suggestion.currentUSD ?? 0)}`}
          </span>
          <button type="button" onClick={accept} className="rounded-md border border-slate-300 px-2 py-0.5 font-semibold text-emerald-700 hover:bg-emerald-50 dark:border-zinc-600 dark:text-emerald-300 dark:hover:bg-emerald-950">
            {suggestion.decision === 'assign' ? `Usar ${formatGenericUSD(suggestion.priceUSD)} como genérico` : `Cambiar a ${formatGenericUSD(suggestion.priceUSD)}`}
          </button>
        </>
      )}
      <button type="button" aria-label="Descartar sugerencia de precio genérico" onClick={onDismiss} className="rounded p-0.5 hover:bg-slate-100 dark:hover:bg-zinc-800">
        <X size={13} />
      </button>
    </p>
  );
}

/**
 * Tarjeta «Precio genérico» de la ventana de precios: siempre a la vista, con botones reales «Asignar precio genérico» /
 * «Cambiar» (edición en la misma tarjeta, `manual`, > 0) y «Quitar» (anula el vigente tras confirmar). Se destaca en
 * ámbar solo cuando es el precio que usan las propuestas (`active`). Funciona también con equipos de referencia: el
 * genérico no vive en el equipo. Sin sesión no se muestra.
 */
export function GenericPriceCard({ item, active: isActive }: { item: SolarEquipmentItem; active: boolean }) {
  const { active, generic } = useGenericPrice(item.id);
  const writable = useSimulationStore((s) => canPriceEquipment(s, item));
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState('');
  if (!active) return null;
  const save = () => {
    const value = Number(draft);
    if (!draft?.trim() || !Number.isFinite(value) || value <= 0) {
      setError('Escribe un precio mayor que cero.');
      return;
    }
    if (!useSimulationStore.getState().setGenericPrice(item.id, value, 'manual')) {
      setError('No se pudo guardar. Revisa tus permisos.');
      return;
    }
    setDraft(null);
    setError('');
  };
  const remove = async () => {
    if (!generic) return;
    const confirmed = await confirmAction({
      title: 'Quitar precio genérico',
      message: `¿Quitar el precio genérico ${formatGenericUSD(generic.priceUSD)} de este equipo? Vuelve el anterior, si lo hay. Las propuestas existentes no cambian.`,
      confirmLabel: 'Quitar',
      tone: 'danger',
    });
    if (confirmed) useSimulationStore.getState().voidPriceObservation(generic.observationId);
  };
  return (
    <section className="offers-generic-card" data-generic-card data-active={isActive ? 'true' : 'false'} aria-labelledby={`generic-${item.id}`}>
      <div className="offers-generic-head">
        <h3 id={`generic-${item.id}`}>
          Precio genérico <InfoTip text="Precio de referencia sin proveedor. Se usa cuando el equipo no tiene ofertas disponibles. Cambiarlo no modifica propuestas existentes." label="Qué es el precio genérico" />
        </h3>
        {draft === null && (
          <p className="offers-generic-value">
            {generic ? (
              <>
                <strong>{formatGenericUSD(generic.priceUSD)}</strong> <span>desde el {formatGenericDate(generic.observedAt)}</span>
              </>
            ) : (
              <span>Sin precio genérico</span>
            )}
          </p>
        )}
      </div>
      {draft !== null ? (
        <form
          className="offers-generic-form"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          <label>
            <span>Precio genérico (US$)</span>
            <input type="number" inputMode="decimal" min="0.01" step="0.01" autoFocus value={draft} aria-invalid={error ? true : undefined} onChange={(event) => setDraft(event.target.value)} />
          </label>
          <button type="submit" className="supplier-button supplier-primary">Guardar</button>
          <button type="button" className="supplier-button" onClick={() => { setDraft(null); setError(''); }}>Cancelar</button>
          {error && <span role="alert" className="offer-error">{error}</span>}
        </form>
      ) : (
        writable && (
          <div className="offers-generic-actions">
            <button type="button" className="supplier-button" onClick={() => setDraft(generic ? String(generic.priceUSD) : '')}>
              {generic ? 'Cambiar' : 'Asignar precio genérico'}
            </button>
            {generic && (
              <button type="button" className="supplier-button supplier-quiet" onClick={() => void remove()}>
                Quitar
              </button>
            )}
          </div>
        )
      )}
    </section>
  );
}
