import React, { useState, useRef, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { useShellMode } from '../../../features/shell/useShellMode';
import { SolarEquipmentItem, EquipmentType } from '../../../types/equipment';
import { chipMagnitude } from '../../../utils/equipmentMatchingUtils';
import { useSimulationStore } from '../../../store/useSimulationStore';
import { isInsideEquipmentPreview } from '../../common/equipment/EquipmentPreviewDialog';
import { Search, ChevronDown, Sparkles, X, Layers, DollarSign } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { effectiveGenericPrice, priceFeatureActive } from '../../../store/slices/equipmentPriceSlice';
import { listNavigation } from '../../../utils/equipmentDisplay';
import { EquipmentOptionRow } from './EquipmentOptionRow';

interface SearchableEquipmentSelectProps {
  type: EquipmentType;
  items: SolarEquipmentItem[];
  selectedValue: string;
  selectedPower?: number; // Para panel (W), inversor (kW) o batería (kWh)
  onSelect: (item: SolarEquipmentItem) => void;
  onOpenScanner: () => void;
  placeholder?: string;
  /** Ya no se usa: los colores salen de los tokens pd-* y cambian con la clase dark. */
  /** Nombre accesible del selector; no se dibuja. */
  label: string;
  /** Contenido junto al disparador (contador); el menú abierto sigue ocupando todo el ancho. */
  trailing?: React.ReactNode;
  /** Solo para pruebas de marcado. */
  defaultOpen?: boolean;
}

export const SearchableEquipmentSelect: React.FC<SearchableEquipmentSelectProps> = ({
  type,
  items,
  selectedValue,
  selectedPower,
  onSelect,
  onOpenScanner,
  placeholder,
  label,
  trailing,
  defaultOpen = false,
}) => {
  const [isOpen, setIsOpen] = useState(defaultOpen);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedBrandFilter, setSelectedBrandFilter] = useState<string>('all');
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  // Móvil: el menú es una hoja a pantalla completa en un portal (fuera del contenedor del dock).
  const mobile = useShellMode() === 'mobile';
  const menuRef = useRef<HTMLDivElement>(null);
  // Precio genérico (ADR 0006): sin sesión la función está apagada y solo cuentan las ofertas.
  const priceState = useSimulationStore(useShallow((s) => ({ syncSettings: s.syncSettings, genericPrices: s.genericPrices, pricePending: s.pricePending })));
  const pricesActive = priceFeatureActive(priceState);

  // Marcas únicas disponibles para este tipo de equipo
  const availableBrands = useMemo(() => {
    const brandCounts = new Map<string, number>();
    (items || []).forEach((it) => {
      if (it.type !== type) return;
      const b = it.brand?.trim() || 'Sin Marca';
      brandCounts.set(b, (brandCounts.get(b) || 0) + 1);
    });
    return Array.from(brandCounts.entries())
      .map(([brand, count]) => ({ brand, count }))
      .sort((a, b) => a.brand.localeCompare(b.brand, 'es', { sensitivity: 'base' }));
  }, [items, type]);

  // Filtrar y ordenar alfabéticamente
  const filteredAndSortedItems = useMemo(() => {
    const q = searchQuery.toLowerCase().trim();
    return (items || [])
      .filter((item) => {
        if (!item || item.type !== type) return false;

        if (selectedBrandFilter !== 'all') {
          const itemBrand = item.brand?.trim() || 'Sin Marca';
          if (itemBrand !== selectedBrandFilter) return false;
        }

        if (!q) return true;
        return (
          (item.displayName && item.displayName.toLowerCase().includes(q)) ||
          (item.brand && item.brand.toLowerCase().includes(q)) ||
          (item.modelSeries && item.modelSeries.toLowerCase().includes(q)) ||
          (item.powerW && item.powerW.toString().includes(q)) ||
          (item.powerKW && item.powerKW.toString().includes(q)) ||
          (item.capacityKWh && item.capacityKWh.toString().includes(q)) ||
          (item.capacityAh && item.capacityAh.toString().includes(q)) ||
          (item.voltageV && item.voltageV.toString().includes(q)) ||
          (item.chemistry && item.chemistry.toLowerCase().includes(q)) ||
          (item.category && item.category.toLowerCase().includes(q))
        );
      })
      .sort((a, b) => (a.displayName || '').localeCompare(b.displayName || '', 'es', { sensitivity: 'base' }));
  }, [items, type, selectedBrandFilter, searchQuery]);

  // Manejar clic afuera para cerrar dropdown
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      // The preview dialog opened from an option lives in a body portal: it is not an outside click.
      if (isInsideEquipmentPreview(event.target)) return;
      // The supplier prices modal is opened from a row: working in it keeps the menu open.
      if (useSimulationStore.getState().supplierPriceModalEquipment) return;
      // So does the ⓘ tooltip of a generic price.
      if ((event.target as Element | null)?.closest?.('[role="tooltip"]')) return;
      if (menuRef.current?.contains(event.target as Node)) return;
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Asegurar que el selector expandido sea visible en el dock lateral
  useEffect(() => {
    if (isOpen && containerRef.current && !mobile) {
      const timer = setTimeout(() => {
        containerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }, 80);
      return () => clearTimeout(timer);
    }
  }, [isOpen, mobile]);

  const handleSelect = (item: SolarEquipmentItem) => {
    onSelect(item);
    setIsOpen(false);
    setSearchQuery('');
    triggerRef.current?.focus();
  };

  const closeToTrigger = () => {
    setIsOpen(false);
    setSearchQuery('');
    triggerRef.current?.focus();
  };

  // Flechas entre el buscador y las opciones, Enter elige y Escape cierra devolviendo el foco al disparador.
  const handleMenuKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    // Los diálogos en portal (vista previa del equipo) burbujean por React, pero no son parte del menú.
    if (!e.currentTarget.contains(e.target as Node)) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeToTrigger();
      return;
    }
    const options = Array.from(listRef.current?.querySelectorAll<HTMLElement>('[role="option"]') ?? []);
    const target = e.target as HTMLElement;
    const inSearch = target === inputRef.current;
    // También desde los botones de una fila (precio, ⓘ, vista previa).
    const index = inSearch ? -1 : options.indexOf(target.closest<HTMLElement>('[role="option"]') as HTMLElement);
    if (!inSearch && index < 0) return;
    if (inSearch && e.key === 'Enter') {
      e.preventDefault();
      if (searchQuery.trim() && filteredAndSortedItems[0]) handleSelect(filteredAndSortedItems[0]);
      return;
    }
    const next = listNavigation(e.key, index, options.length);
    if (next === null) return;
    e.preventDefault();
    (next < 0 ? inputRef.current : options[next])?.focus();
  };

  const isPanel = type === 'panel';
  const isBattery = type === 'battery';

  const getPlaceholderText = () => {
    if (placeholder) return placeholder;
    if (isPanel) return 'Seleccionar módulo solar...';
    if (isBattery) return 'Seleccionar batería de almacenamiento...';
    return 'Seleccionar inversor...';
  };

  const getSearchPlaceholderText = () => {
    if (isPanel) return 'Buscar marca, modelo o W...';
    if (isBattery) return 'Buscar marca, kWh, Ah o V...';
    return 'Buscar marca, modelo o kW...';
  };

  const matchingItem = useMemo(() => {
    if (!selectedValue) return null;
    const exact = (items || []).find((item) => item.type === type && item.displayName === selectedValue);
    if (exact) return exact;

    const norm = selectedValue.toLowerCase().replace(/[^a-z0-9]/g, '');
    const byNorm = (items || []).find((item) => {
      if (item.type !== type) return false;
      const normItem = item.displayName.toLowerCase().replace(/[^a-z0-9]/g, '');
      return normItem === norm || normItem.includes(norm) || norm.includes(normItem);
    });
    if (byNorm) return byNorm;

    if (type === 'battery' && (norm.includes('hina') || norm.includes('powergem'))) {
      const hina = (items || []).find(
        (item) => item.type === 'battery' && (item.brand.toLowerCase().includes('hina') || item.displayName.toLowerCase().includes('hina'))
      );
      if (hina) return hina;
    }

    if (selectedPower && selectedPower > 0) {
      if (type === 'battery') {
        const byCap = (items || []).find((item) => item.type === 'battery' && item.capacityKWh && Math.abs(item.capacityKWh - selectedPower) <= 0.5);
        if (byCap) return byCap;
      } else if (type === 'panel') {
        const byW = (items || []).find((item) => item.type === 'panel' && item.powerW && Math.abs(item.powerW - selectedPower) <= 5);
        if (byW) return byW;
      } else if (type === 'inverter') {
        const byKW = (items || []).find((item) => item.type === 'inverter' && item.powerKW && Math.abs(item.powerKW - selectedPower) <= 0.5);
        if (byKW) return byKW;
      }
    }

    return null;
  }, [items, type, selectedValue, selectedPower]);

  // La del grupo (la que se cotiza); la del modelo emparejado solo si el grupo no tiene.
  const effectivePower = useMemo(() => {
    const matched = !matchingItem ? undefined : isPanel ? matchingItem.powerW : isBattery ? matchingItem.capacityKWh : matchingItem.powerKW;
    return chipMagnitude(selectedPower, matched);
  }, [matchingItem, isPanel, isBattery, selectedPower]);

  const unitText = isPanel ? 'W' : isBattery ? 'kWh' : 'kW';
  const triggerId = React.useId();
  const listId = `${triggerId}-list`;

  return (
    <div className="relative min-w-0" ref={containerRef}>
      {/* Selector: lupa, nombre del modelo y potencia en mono */}
      <div className="flex items-center gap-2">
      <button
        ref={triggerRef}
        type="button"
        aria-label={`${label}: ${selectedValue || 'sin seleccionar'}`}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        aria-controls={isOpen ? listId : undefined}
        onClick={() => {
          setIsOpen(!isOpen);
          if (!isOpen) {
            setTimeout(() => inputRef.current?.focus(), 50);
          }
        }}
        className={`flex h-[34px] min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md border bg-pd-field px-2.5 text-left ${
          isOpen ? 'border-pd-accent' : 'border-pd-field-border hover:border-pd-outline'
        }`}
      >
        <Search size={14} strokeWidth={2} aria-hidden="true" className="flex-none text-pd-muted" />
        <span className={`min-w-0 flex-1 truncate text-[13px] font-medium ${selectedValue ? 'text-pd-text' : 'font-normal text-pd-subtle'}`}>
          {selectedValue || getPlaceholderText()}
        </span>
        {effectivePower ? <span className="flex-none font-mono text-xs text-pd-muted">{`${effectivePower} ${unitText}`}</span> : null}
        <ChevronDown size={14} strokeWidth={2} aria-hidden="true" className={`flex-none text-pd-muted transition-transform ${isOpen ? 'rotate-180' : ''}`} />
      </button>
      {trailing}
      </div>

      {/* Menú con buscador en tiempo real, en flujo normal para expandir la sección; en móvil, hoja a pantalla completa. */}
      {isOpen && (() => {
        const menu = (
        <div
          ref={menuRef}
          className={mobile
            ? 'sim-m-select fixed inset-0 z-[70] flex h-[100dvh] flex-col bg-pd-panel text-pd-text'
            : 'mt-1.5 w-full overflow-hidden rounded-md border border-pd-field-border bg-pd-panel text-pd-text shadow-lg'}
          onKeyDown={handleMenuKeyDown}
          {...(mobile ? { role: 'dialog', 'aria-modal': true, 'aria-label': label } : {})}
        >
          {mobile && (
            <div className="flex flex-none items-center gap-2 border-b border-pd-border py-1 pl-4 pr-1 pt-[max(4px,env(safe-area-inset-top))]">
              <h2 className="m-0 min-w-0 flex-1 truncate text-base font-semibold">{label}</h2>
              <button type="button" aria-label="Cerrar" onClick={closeToTrigger} className="flex h-11 w-11 flex-none cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-pd-muted">
                <X size={20} strokeWidth={2} aria-hidden="true" />
              </button>
            </div>
          )}
          <div className={`flex items-center gap-2 border-b border-pd-border ${mobile ? 'flex-none px-4 py-1' : 'px-2.5 py-2'}`}>
            <Search size={mobile ? 18 : 14} strokeWidth={2} aria-hidden="true" className="flex-none text-pd-muted" />
            <input
              ref={inputRef}
              type={mobile ? 'search' : 'text'}
              value={searchQuery}
              aria-label="Buscar en el catálogo"
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={getSearchPlaceholderText()}
              className={`min-w-0 flex-1 border-0 bg-transparent p-0 text-pd-text outline-none placeholder:text-pd-subtle ${mobile ? 'min-h-[44px] text-base' : 'text-[13px]'}`}
            />
            {searchQuery ? (
              <button
                type="button"
                aria-label="Borrar búsqueda"
                onClick={() => {
                  setSearchQuery('');
                  inputRef.current?.focus();
                }}
                className={mobile ? 'flex h-11 w-11 flex-none cursor-pointer items-center justify-center border-0 bg-transparent text-pd-muted' : 'flex-none cursor-pointer border-0 bg-transparent p-0.5 text-pd-muted hover:text-pd-text'}
              >
                <X size={12} strokeWidth={2} aria-hidden="true" />
              </button>
            ) : (
              <span className="flex-none font-mono text-[11px] text-pd-muted">{filteredAndSortedItems.length}</span>
            )}
          </div>

          {/* Filtro rápido por marca */}
          {availableBrands.length > 1 && (
            <div data-brand-filter className={mobile ? 'flex flex-none items-center gap-1.5 overflow-x-auto border-b border-pd-border px-4 py-2 [scrollbar-width:none]' : 'flex max-h-[88px] flex-wrap items-center gap-1 overflow-y-auto border-b border-pd-border px-2 py-1.5'}>
              <button
                type="button"
                aria-pressed={selectedBrandFilter === 'all'}
                onClick={() => setSelectedBrandFilter('all')}
                className={`flex-none cursor-pointer rounded border-0 ${mobile ? 'min-h-[36px] whitespace-nowrap px-3 text-xs' : 'px-2 py-0.5 text-[11px]'} font-medium ${
                  selectedBrandFilter === 'all' ? 'bg-pd-accent text-pd-on-accent' : 'bg-pd-field text-pd-muted'
                }`}
              >
                Todas ({(items || []).filter((i) => i.type === type).length})
              </button>
              {availableBrands.map(({ brand, count }) => (
                <button
                  key={brand}
                  type="button"
                  aria-pressed={selectedBrandFilter === brand}
                  onClick={() => setSelectedBrandFilter(selectedBrandFilter === brand ? 'all' : brand)}
                  className={`flex flex-none cursor-pointer items-center gap-1 rounded border-0 ${mobile ? 'min-h-[36px] whitespace-nowrap px-3 text-xs' : 'px-2 py-0.5 text-[11px]'} font-medium ${
                    selectedBrandFilter === brand ? 'bg-pd-accent text-pd-on-accent' : 'bg-pd-field text-pd-muted'
                  }`}
                >
                  <span>{brand}</span>
                  <span className="font-mono text-[10px] opacity-80">({count})</span>
                </button>
              ))}
            </div>
          )}

          <div ref={listRef} id={listId} role="listbox" aria-label={label} className={mobile ? 'min-h-0 flex-1 overflow-y-auto overscroll-contain p-2' : 'max-h-[440px] overflow-y-auto p-1'}>
            {filteredAndSortedItems.length === 0 ? (
              <div className="p-4 text-center">
                <p className="m-0 text-xs text-pd-muted">
                  No se encontraron {isPanel ? 'paneles' : isBattery ? 'baterías' : 'inversores'}.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setIsOpen(false);
                    onOpenScanner();
                  }}
                  className="mx-auto mt-2 flex cursor-pointer items-center gap-1 border-0 bg-transparent p-0 text-xs font-semibold text-pd-accent hover:underline"
                >
                  <Sparkles size={12} strokeWidth={2} aria-hidden="true" />
                  <span>Escanear ficha técnica con IA</span>
                </button>
              </div>
            ) : (
              filteredAndSortedItems.map((item) => (
                <EquipmentOptionRow
                  key={item.id}
                  item={item}
                  generic={pricesActive ? effectiveGenericPrice(priceState, item.id) : null}
                  selected={selectedValue === item.displayName}
                  onSelect={handleSelect}
                />
              ))
            )}
          </div>

          {/* Pie: escáner de fichas con IA, precios con IA y administrar catálogo */}
          <div className={mobile ? 'sim-m-select-foot grid flex-none grid-cols-3 gap-2 border-t border-pd-border px-4 pt-2 pb-[max(8px,env(safe-area-inset-bottom))]' : 'flex items-center gap-1 border-t border-pd-border p-1.5'}>
            <button
              type="button"
              onClick={() => {
                setIsOpen(false);
                onOpenScanner();
              }}
              className={`flex ${mobile ? 'h-11 text-xs' : 'h-7 flex-1 text-[11px]'} cursor-pointer items-center justify-center gap-1 whitespace-nowrap rounded-md border-0 bg-pd-accent px-2 font-semibold text-pd-on-accent`}
            >
              <Sparkles size={12} strokeWidth={2} aria-hidden="true" />
              <span>Escanear ficha</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setIsOpen(false);
                useSimulationStore.getState().openAIPriceCatalogModal();
              }}
              title="Escanear listas de precios comerciales de proveedores con IA"
              className={`flex ${mobile ? 'h-11 justify-center text-xs' : 'h-7 text-[11px]'} cursor-pointer items-center gap-1 whitespace-nowrap rounded-md border border-pd-outline bg-transparent px-2 font-medium text-pd-strong`}
            >
              <DollarSign size={12} strokeWidth={2} aria-hidden="true" />
              <span>Precios IA</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setIsOpen(false);
                useSimulationStore.getState().openSettingsModal('equipment');
              }}
              title="Administrar catálogo en Ajustes"
              className={`flex ${mobile ? 'h-11 justify-center text-xs' : 'h-7 text-[11px]'} cursor-pointer items-center gap-1 whitespace-nowrap rounded-md border border-pd-outline bg-transparent px-2 font-medium text-pd-strong`}
            >
              <Layers size={12} strokeWidth={2} aria-hidden="true" />
              <span>Catálogo</span>
            </button>
          </div>
        </div>
        );
        return mobile && typeof document !== 'undefined' ? createPortal(menu, document.body) : menu;
      })()}
    </div>
  );
};
