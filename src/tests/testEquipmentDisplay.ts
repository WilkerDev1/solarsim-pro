import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { EquipmentSupplierPrice, SolarEquipmentItem } from '../types/equipment';
import type { GenericPriceInfo } from '../../shared/equipmentPrices';
import { displayedEquipmentPrice, equipmentRowSummary, listNavigation } from '../utils/equipmentDisplay';
import { useSimulationStore } from '../store/useSimulationStore';
import { openPrices } from '../components/simulator/sidebar/EquipmentOptionRow';
import { SearchableEquipmentSelect } from '../components/simulator/sidebar/SearchableEquipmentSelect';

const item = (over: Partial<SolarEquipmentItem> & Pick<SolarEquipmentItem, 'id' | 'type' | 'displayName'>): SolarEquipmentItem =>
  ({ brand: 'Marca', modelSeries: '', createdAt: '2026-01-01', updatedAt: '2026-01-01', ...over });
const offer = (id: string, supplierName: string, priceUSD: number, extra: Partial<EquipmentSupplierPrice> = {}): EquipmentSupplierPrice =>
  ({ id, supplierName, priceUSD, updatedAt: '2026-01-01', ...extra });
const generic: GenericPriceInfo = { priceUSD: 88.5, observedAt: '2026-11-01T12:00:00.000Z', observationId: 'po-00000000-0000-4000-8000-000000000201' };

// --- Precio mostrado: proveedor antes que genérico, genérico antes que nada ---
{
  const panel = item({ id: 'p', type: 'panel', displayName: 'P', powerW: 600, supplierPrices: [offer('a', 'Alfa', 96), offer('b', 'Beta', 90), offer('c', 'Gamma', 10, { stockStatus: 'out_of_stock' })] });
  assert.deepEqual(displayedEquipmentPrice(panel, generic), { kind: 'supplier', priceUSD: 90, perWpUSD: 0.15, supplierName: 'Beta', offers: 3 });
  const preferred = displayedEquipmentPrice({ ...panel, preferredSupplierId: 'a' }, generic);
  assert.equal(preferred.kind === 'supplier' && preferred.priceUSD, 96, 'la oferta preferida manda, igual que al cotizar');

  const onlyGeneric = item({ id: 'g', type: 'panel', displayName: 'G', powerW: 590 });
  assert.deepEqual(displayedEquipmentPrice(onlyGeneric, generic), { kind: 'generic', priceUSD: 88.5, perWpUSD: 0.15, offers: 0 });
  const soldOut = displayedEquipmentPrice({ ...onlyGeneric, supplierPrices: [offer('c', 'Gamma', 10, { stockStatus: 'out_of_stock' })] }, generic);
  assert.deepEqual([soldOut.kind, soldOut.offers], ['generic', 1], 'solo ofertas agotadas: precio genérico');

  assert.deepEqual(displayedEquipmentPrice(onlyGeneric, null), { kind: 'none', offers: 0 });
  const inverter = displayedEquipmentPrice(item({ id: 'i', type: 'inverter', displayName: 'I', powerKW: 8 }), generic);
  assert.equal(inverter.kind === 'generic' && inverter.perWpUSD, undefined, 'precio por Wp solo en módulos');
  const noPower = displayedEquipmentPrice(item({ id: 'n', type: 'panel', displayName: 'N' }), generic);
  assert.equal(noPower.kind === 'generic' && noPower.perWpUSD, undefined, 'sin potencia no hay precio por Wp');
}

// --- Resumen de la fila: nombre sin prefijo ni potencia repetida, potencia y tipo ---
{
  const canadian = equipmentRowSummary(item({ id: 'c', type: 'panel', brand: 'Canadian Solar', displayName: 'Módulos Canadian Solar CS6.1-72TB-590 (590W)', powerW: 590, category: 'Bifacial N-Type TOPCon', efficiencyPct: 21.8, tempCoeff: -0.29 }));
  assert.deepEqual(canadian, { title: 'Canadian Solar CS6.1-72TB-590', power: '590 W', tags: ['Bifacial', 'TOPCon'], brand: undefined });

  const deye = equipmentRowSummary(item({ id: 'd', type: 'inverter', brand: 'Deye', displayName: 'Inversor Deye SUN-10K-SG05LP2-US-SM3 (10.0Kw)', powerKW: 10, category: 'Inversor Híbrido Split Phase', voltageMPPT: '150-425V' }));
  assert.deepEqual(deye, { title: 'Deye SUN-10K-SG05LP2-US-SM3', power: '10 kW', tags: ['Híbrido', 'Split-phase'], brand: undefined });

  const lux = equipmentRowSummary(item({ id: 'l', type: 'inverter', brand: 'LuxpowerTek', displayName: 'Inversor Lux Power LXP-LB-US 8K (8.0Kw)', powerKW: 8, category: 'Híbrido Split Phase 120/240V' }));
  assert.equal(lux.brand, undefined, '«Lux Power» ya nombra a LuxpowerTek');

  const nameless = equipmentRowSummary(item({ id: 'x', type: 'inverter', brand: 'Huawei', displayName: 'Inversor SUN2000-20KTL (20kW)', powerKW: 20, category: 'On-Grid Trifásico' }));
  assert.deepEqual(nameless, { title: 'SUN2000-20KTL', power: '20 kW', tags: ['On-grid', 'Trifásico'], brand: 'Huawei' });

  const mono = equipmentRowSummary(item({ id: 'm', type: 'inverter', displayName: 'Inversor de inyección monofásico X', powerKW: 5 }));
  assert.deepEqual(mono.tags, ['On-grid', 'Monofásico']);

  const battery = equipmentRowSummary(item({ id: 'b', type: 'battery', brand: 'HinaESS', displayName: 'Batería HinaESS PowerGem Max (16.08kWh)', capacityKWh: 16.08, category: 'Batería Litio LiFePO4', voltageV: 51.2, dodPct: 90 }));
  assert.deepEqual(battery, { title: 'HinaESS PowerGem Max', power: '16.08 kWh', tags: ['LFP', '51.2 V'], brand: undefined });
  const high = equipmentRowSummary(item({ id: 'h', type: 'battery', displayName: 'Batería Torre HV', capacityKWh: 20, chemistry: 'NMC', voltageV: 384 }));
  assert.deepEqual(high.tags, ['NMC', '384 V'], 'el voltaje distingue modelos de igual capacidad');
  assert.deepEqual(equipmentRowSummary(item({ id: 'hv', type: 'battery', displayName: 'Torre alto voltaje', capacityKWh: 20 })).tags, ['Alto voltaje'], 'sin cifra, la palabra');

  // Sin etiquetas falsas.
  const tags = (displayName: string, type: SolarEquipmentItem['type'] = 'inverter', extra: Partial<SolarEquipmentItem> = {}) =>
    equipmentRowSummary(item({ id: 't', type, displayName, ...extra })).tags;
  assert.deepEqual(tags('Inversor Microcare 5kW'), [], 'una marca con «micro» no es un microinversor');
  assert.deepEqual(tags('Microinversor X'), ['Microinversor']);
  assert.deepEqual(tags('Inversor Híbrido 8kW 2 MPPT strings'), ['Híbrido'], '«strings» de MPPT no es on-grid');
  assert.deepEqual(tags('Inversor string 20kW'), ['On-grid']);
  assert.deepEqual(tags('Panel Monofacial 450', 'panel', { bifacialityPct: 70 }), ['Monofacial']);
  // El prefijo no deja el título empezando por «de».
  assert.equal(equipmentRowSummary(item({ id: 'de', type: 'battery', displayName: 'Batería de Litio 5 kWh', capacityKWh: 5 })).title, 'Batería de Litio 5 kWh');

  // Una cifra entre paréntesis que no es la potencia del equipo se conserva.
  const other = equipmentRowSummary(item({ id: 'o', type: 'panel', displayName: 'Panel Kit (100W) Pro', powerW: 600 }));
  assert.equal(other.title, 'Kit (100W) Pro');
  const bare = equipmentRowSummary(item({ id: 'e', type: 'panel', displayName: 'Panel (600W)', powerW: 600 }));
  assert.ok(bare.title.length > 0, 'el título nunca queda vacío');
}

// --- Teclado de la lista: flechas, Inicio y Fin; subir desde la primera vuelve al buscador ---
{
  assert.equal(listNavigation('ArrowDown', -1, 3), 0);
  assert.equal(listNavigation('ArrowDown', 0, 3), 1);
  assert.equal(listNavigation('ArrowDown', 2, 3), 2);
  assert.equal(listNavigation('ArrowUp', 2, 3), 1);
  assert.equal(listNavigation('ArrowUp', 0, 3), -1);
  assert.equal(listNavigation('Home', 2, 3), 0);
  assert.equal(listNavigation('End', 0, 3), 2);
  assert.equal(listNavigation('ArrowDown', -1, 0), null);
  assert.equal(listNavigation('a', 0, 3), null);
  assert.equal(listNavigation('Home', -1, 3), null, 'en el buscador Inicio/Fin mueven el cursor');
}

// --- El selector muestra el precio como botón; el genérico en ámbar con ⓘ; sin precio, «Agregar precio» ---
{
  const items = [
    item({ id: 'p1', type: 'panel', brand: 'Alfa Solar', displayName: 'Módulos Alfa Solar A-600 (600W)', powerW: 600, efficiencyPct: 22.1, tempCoeff: -0.29, isCustom: true, supplierPrices: [offer('s1', 'Distribuidora Uno', 90)] }),
    item({ id: 'p2', type: 'panel', brand: 'Beta', displayName: 'Beta B-590', powerW: 590 }),
    item({ id: 'p3', type: 'panel', brand: 'Beta', displayName: 'Beta B-580', powerW: 580 }),
  ];
  const render = () => {
    Object.assign(useSimulationStore.getInitialState(), useSimulationStore.getState());
    return renderToStaticMarkup(React.createElement(SearchableEquipmentSelect, { type: 'panel', items, selectedValue: '', onSelect: () => {}, onOpenScanner: () => {}, label: 'Modelo', defaultOpen: true }));
  };
  const syncSettings = useSimulationStore.getState().syncSettings;
  useSimulationStore.setState({
    syncSettings: { ...syncSettings, serverUrl: 'https://catalog.invalid', authToken: 'synthetic', currentUser: { id: 'qa', name: 'QA', email: 'qa@example.invalid', role: 'EDITOR', organizationId: 'org-qa' } },
    genericPrices: { p2: generic }, pricePending: { observations: [], voids: [] },
  });
  const markup = render();
  const options = markup.slice(markup.indexOf('role="listbox"')).split('role="option"').slice(1);
  assert.equal(options.length, 3);
  const row = (name: string) => options.find((option) => option.includes(name))!;

  const supplied = row('Alfa Solar A-600');
  assert.match(supplied, /<button[^>]*data-price-kind="supplier"[^>]*>/);
  assert.match(supplied, /US\$\s?90[.,]00/);
  assert.match(supplied, /\$0[.,]150\/Wp/);
  assert.match(supplied, /aria-label="[^"]*Distribuidora Uno[^"]*"/);
  assert.doesNotMatch(supplied, /pd-warn-text|sin proveedor/, 'la oferta usa el color normal');
  assert.doesNotMatch(supplied, /22\.1|0\.29|>IA<|Módulos Alfa Solar A-600 \(600W\)</, 'sin descripción sobrante');
  assert.equal(supplied.match(/>[^<]*Alfa Solar[^<]*</g)!.length, 1, 'la marca se lee una vez');

  const referential = row('Beta B-590');
  assert.match(referential, /data-price-kind="generic"[^>]*class="[^"]*text-pd-warn-text/);
  assert.match(referential, /US\$\s?88[.,]50/);
  assert.match(referential, /Precio genérico, sin proveedor/);
  assert.match(referential, /aria-label="Sobre el precio genérico"/);
  // El ⓘ va en la línea del nombre para no quitarle sitio a potencia y tipo.
  assert.ok(referential.indexOf('Sobre el precio genérico') < referential.indexOf('590 W'));

  const unpriced = row('Beta B-580');
  assert.match(unpriced, /data-price-kind="none"/);
  assert.match(unpriced, />Agregar precio</);
  assert.doesNotMatch(markup, /\+ Prov\.|[0-9] prov\./);

  // Dos líneas: nombre y $/Wp arriba; potencia, tipo y precio abajo. Ninguna etiqueta se parte.
  assert.ok(supplied.indexOf('/Wp') < supplied.indexOf('600 W'), 'el precio por Wp va junto al nombre');
  assert.ok(supplied.indexOf('600 W') < supplied.indexOf('data-price-kind'), 'el precio va en la línea de potencia y tipo');
  assert.match(supplied, /<span class="whitespace-nowrap">600 W<\/span>/);

  // Chips de marca: se acomodan en varias líneas en vez de cortarse.
  const chips = markup.match(/<div[^>]*data-brand-filter[^>]*>/)?.[0] ?? '';
  assert.match(chips, /flex-wrap/);
  assert.doesNotMatch(chips, /overflow-x-auto/);
  useSimulationStore.setState({ syncSettings, genericPrices: {} });
}

// --- Al cerrar los proveedores el foco vuelve al precio, salvo que se abra el escáner de precios encima ---
{
  let focused = 0;
  const button = { isConnected: true, focus: () => { focused += 1; } } as unknown as HTMLButtonElement;
  const target = item({ id: 'f', type: 'panel', displayName: 'F' });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
  openPrices(target, button);
  useSimulationStore.getState().closeSupplierPriceModal();
  await settle();
  assert.equal(focused, 1);
  openPrices(target, button);
  useSimulationStore.getState().openAIPriceCatalogModal();
  useSimulationStore.getState().closeSupplierPriceModal();
  await settle();
  assert.equal(focused, 1, 'el foco no queda detrás del escáner');
  useSimulationStore.getState().closeAIPriceCatalogModal();
}

console.log('testEquipmentDisplay: OK');
