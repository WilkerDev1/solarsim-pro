import React from 'react';
import { InfoTip } from '../../ui';
import { NumberField } from './NumberField';
import { createPriceCommitTracker } from './priceCommit';
import type { GroupPriceView } from './groupPricing';

export interface UnitPriceFieldProps {
  /** Id del campo y su ancla (`data-dock-anchor`, fieldAnchors): `pd-cost-<tipo>-<índice>`. */
  id: string;
  /** Texto accesible («Precio por panel en dólares»): el campo no lleva etiqueta visible. */
  ariaLabel: string;
  value: number | undefined;
  onChange: (value: number) => void;
  onCommit?: (previousUSD: number | undefined, priceUSD: number) => void;
}

const hasWindowFocus = () => typeof document === 'undefined' || document.hasFocus();

/**
 * Precio unitario de un grupo en su tarjeta: `$ [precio] c/u`. Escribe en cada tecla; la confirmación (Regla 2) es aparte:
 * Enter, o salir del campo con la ventana enfocada, y solo si cambió respecto al valor al entrar (`priceCommit.ts`).
 */
export const UnitPriceField: React.FC<UnitPriceFieldProps> = ({ id, ariaLabel, value, onChange, onCommit }) => {
  const tracker = React.useRef(createPriceCommitTracker());
  // El valor confirmado es el del grupo (cada tecla ya lo escribió); se lee del último render, no del evento.
  const latest = React.useRef(value);
  latest.current = value;
  const commit = (reason: 'enter' | 'blur') => {
    const result = tracker.current.commit(latest.current ?? 0, reason, hasWindowFocus());
    if (result && onCommit) onCommit(result.previousUSD, result.priceUSD);
  };
  return (
    <div data-dock-anchor={id} className="min-w-0 flex-1">
      <NumberField
        id={id}
        aria-label={ariaLabel}
        step="any"
        prefix="$"
        suffix="c/u"
        value={value}
        placeholder={value === undefined ? 'Sin precio' : undefined}
        onValue={onChange}
        onFocus={onCommit ? () => tracker.current.focus(latest.current) : undefined}
        onBlur={onCommit ? () => commit('blur') : undefined}
        onKeyDown={onCommit ? (event) => { if (event.key === 'Enter') commit('enter'); } : undefined}
      />
    </div>
  );
};

type PriceSourceProps = Pick<GroupPriceView, 'supplierName' | 'supplierTitle' | 'genericLabel' | 'suppliersLabel' | 'onOpenSuppliers'>;

/** Procedencia del precio (proveedor asignado o «Genérico ⓘ») y el enlace a los proveedores, en gris a la derecha. */
export const PriceSource: React.FC<PriceSourceProps> = ({ supplierName, supplierTitle, genericLabel, suppliersLabel, onOpenSuppliers }) => {
  const source = supplierName ? (
    <span className="min-w-0 truncate" title={supplierTitle}>{supplierName}</span>
  ) : genericLabel ? (
    <span className="flex flex-none items-center gap-0.5">
      <span>Genérico</span>
      <InfoTip text={genericLabel.tip} label="Sobre el precio genérico" />
    </span>
  ) : null;
  const link = suppliersLabel && onOpenSuppliers ? (
    <button
      type="button"
      onClick={onOpenSuppliers}
      className="flex-none cursor-pointer border-0 bg-transparent p-0 text-[11px] font-semibold text-pd-strong underline underline-offset-2"
    >
      {suppliersLabel}
    </button>
  ) : null;
  if (!source && !link) return null;
  return (
    <span className="ml-auto flex min-w-0 items-center justify-end gap-1 text-[11px] text-pd-muted">
      {source}
      {source && link && <span aria-hidden="true">·</span>}
      {link}
    </span>
  );
};
