// Fila compacta del selector de equipos: nombre, potencia y tipo en dos líneas y el precio como botón.
import React from 'react';
import { Check } from 'lucide-react';
import type { GenericPriceInfo } from '../../../../shared/equipmentPrices';
import type { SolarEquipmentItem } from '../../../types/equipment';
import { useSimulationStore } from '../../../store/useSimulationStore';
import { displayedEquipmentPrice, equipmentRowSummary, type DisplayedPrice } from '../../../utils/equipmentDisplay';
import { formatGenericUSD, GENERIC_PRICE_TIP } from '../../common/equipment/genericPriceFormat';
import { EquipmentPreviewThumb } from '../../common/equipment/EquipmentPreviewThumb';
import { InfoTip } from '../params/ui/InfoTip';

const priceTitle = (price: DisplayedPrice) => {
  const offers = `${price.offers} ${price.offers === 1 ? 'oferta' : 'ofertas'}`;
  if (price.kind === 'supplier') return `${formatGenericUSD(price.priceUSD)} de ${price.supplierName} (${offers}). Ver proveedores y precios`;
  if (price.kind === 'generic') return `${formatGenericUSD(price.priceUSD)}, ${GENERIC_PRICE_TIP.toLowerCase()}. Ver proveedores y precios`;
  return price.offers ? `Sin precio disponible (${offers}). Ver proveedores y precios` : 'Agregar precio de proveedor';
};

export const EquipmentOptionRow: React.FC<{
  item: SolarEquipmentItem;
  generic: GenericPriceInfo | null;
  selected: boolean;
  onSelect: (item: SolarEquipmentItem) => void;
}> = ({ item, generic, selected, onSelect }) => {
  const summary = equipmentRowSummary(item);
  const price = displayedEquipmentPrice(item, generic);
  const meta = [summary.brand, summary.power, ...summary.tags].filter(Boolean).join(' · ');
  const title = priceTitle(price);

  return (
    <div
      role="option"
      aria-selected={selected}
      tabIndex={0}
      onClick={() => onSelect(item)}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelect(item);
        }
      }}
      className={`flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 hover:bg-pd-field ${selected ? 'bg-pd-item' : ''}`}
    >
      <EquipmentPreviewThumb item={item} size={24} />
      <div className="min-w-0 flex-1">
        <span className={`block break-words text-xs leading-tight text-pd-text ${selected ? 'font-semibold' : 'font-medium'}`} title={item.displayName}>
          {selected && <Check size={12} strokeWidth={2.5} aria-hidden="true" className="mr-1 inline-block align-[-1px] text-pd-accent" />}
          {summary.title}
        </span>
        {meta && <span className="mt-0.5 block break-words text-[11px] leading-tight text-pd-muted">{meta}</span>}
      </div>
      {/* El clic, el teclado y el ⓘ del precio no eligen el equipo. */}
      <div className="flex flex-none items-center" onClick={(e) => e.stopPropagation()}>
        {price.kind === 'generic' && <InfoTip text={GENERIC_PRICE_TIP} label="Sobre el precio genérico" />}
        <button
          type="button"
          data-price-kind={price.kind}
          onClick={() => useSimulationStore.getState().openSupplierPriceModal(item)}
          title={title}
          aria-label={title}
          className={`flex flex-none cursor-pointer flex-col items-end rounded border border-transparent bg-transparent px-1 py-0.5 leading-tight hover:border-pd-outline ${
            price.kind === 'generic' ? 'text-pd-warn-text' : 'text-pd-text'
          }`}
        >
          {price.kind === 'none' ? (
            <span className="whitespace-nowrap text-[11px] font-medium text-pd-muted underline underline-offset-2">{price.offers ? 'Ver ofertas' : 'Agregar precio'}</span>
          ) : (
            <>
              <span className="whitespace-nowrap font-mono text-xs font-semibold">{formatGenericUSD(price.priceUSD)}</span>
              {price.perWpUSD !== undefined && <span className="whitespace-nowrap font-mono text-[10px] opacity-80">${price.perWpUSD.toFixed(3)}/Wp</span>}
            </>
          )}
        </button>
      </div>
    </div>
  );
};
