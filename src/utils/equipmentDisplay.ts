// Cómo se muestra un equipo en el catálogo y en el selector del dock: precio y resumen de la fila. Puro.
import { resolveAutoPrice, type GenericPriceInfo } from '../../shared/equipmentPrices';
import type { SolarEquipmentItem } from '../types/equipment';

export type DisplayedPrice = { offers: number } & (
  | { kind: 'supplier'; priceUSD: number; perWpUSD?: number; supplierName: string }
  | { kind: 'generic'; priceUSD: number; perWpUSD?: number }
  | { kind: 'none' }
);

/** El mismo precio con el que se cotiza (`resolveAutoPrice`: oferta → genérico → nada). */
export function displayedEquipmentPrice(item: SolarEquipmentItem, generic: GenericPriceInfo | null | undefined): DisplayedPrice {
  const offers = item.supplierPrices?.length ?? 0;
  const price = resolveAutoPrice(item, generic);
  if (!price) return { kind: 'none', offers };
  const perWpUSD = item.type === 'panel' && item.powerW && item.powerW > 0 ? Math.round((price.priceUSD / item.powerW) * 1000) / 1000 : undefined;
  const base = { offers, priceUSD: price.priceUSD, ...(perWpUSD !== undefined && { perWpUSD }) };
  return price.kind === 'supplier' ? { ...base, kind: 'supplier', supplierName: price.offer.supplierName } : { ...base, kind: 'generic' };
}

export interface EquipmentRowSummary {
  /** Nombre sin «Módulos/Inversor/Batería» ni la potencia entre paréntesis. */
  title: string;
  power: string;
  tags: string[];
  /** Solo cuando el nombre no la dice. */
  brand?: string;
}

const plain = (text: string) => text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const compact = (text: string) => plain(text).replace(/[^a-z0-9]/g, '');
const TYPE_PREFIX = /^(?:m[oó]dulos?|paneles|panel|inversor(?:es)?|bater[ií]as?)(?:\s+(?:solar(?:es)?|fotovoltaicos?))?\s+(?!del?\s)/i;

const magnitudeOf = (item: SolarEquipmentItem): { value?: number; unit: string; written: RegExp } =>
  item.type === 'panel' ? { value: item.powerW, unit: 'W', written: /^wp?$/i }
  : item.type === 'inverter' ? { value: item.powerKW, unit: 'kW', written: /^kwp?$/i }
  : { value: item.capacityKWh, unit: 'kWh', written: /^kwh$/i };

function brandInName(brand: string, name: string): boolean {
  const wanted = compact(brand);
  const found = compact(name);
  if (!wanted) return true;
  // «LuxpowerTek» frente a «Lux Power»: basta un arranque largo de la marca.
  return found.includes(wanted) || (wanted.length > 6 && found.includes(wanted.slice(0, Math.max(6, wanted.length - 3))));
}

type Rule = [label: string, pattern: RegExp];
const INVERTER_RULES: Rule[] = [
  ['Híbrido', /hibrid|hybrid/],
  ['Off-grid', /off[\s-]?grid|aislad/],
  ['On-grid', /on[\s-]?grid|grid[\s-]?tie|inyeccion|conectado a (?:la )?red|string inverter|inversor (?:de )?string/],
  ['Microinversor', /micro[\s-]?invers?or|micro[\s-]?inverter/],
  ['Split-phase', /split|bifasic/],
  ['Trifásico', /trifasic|three[\s-]?phase|3[\s-]?phase/],
  ['Monofásico', /monofasic|single[\s-]?phase/],
];
const PANEL_RULES: Rule[] = [
  ['Bifacial', /bifacial/],
  ['Monofacial', /monofacial/],
  ['TOPCon', /topcon/],
  ['HJT', /\bhjt\b|heteroun|heterojunction/],
  ['PERC', /\bperc\b/],
];

function typeTags(item: SolarEquipmentItem): string[] {
  const text = plain([item.category, item.displayName, item.cellType, item.chemistry].filter(Boolean).join(' '));
  const match = (rules: Rule[]) => rules.filter(([, pattern]) => pattern.test(text)).map(([label]) => label);
  let tags: string[];
  if (item.type === 'inverter') tags = match(INVERTER_RULES);
  else if (item.type === 'panel') {
    tags = match(PANEL_RULES);
    if (item.bifacialityPct && !tags.includes('Bifacial') && !tags.includes('Monofacial')) tags.unshift('Bifacial');
    if (!tags.length && /monocristalin/.test(text)) tags = ['Monocristalino'];
  } else {
    tags = match([['LFP', /lifepo4|\blfp\b/], ['NMC', /\bnmc\b/], ['AGM', /\bagm\b/], ['Gel', /\bgel\b/]]);
    if (item.voltageV) tags.push(`${item.voltageV} V`);
    else if (/alto voltaje|high voltage/.test(text)) tags.push('Alto voltaje');
  }
  return tags.slice(0, 3);
}

export function equipmentRowSummary(item: SolarEquipmentItem): EquipmentRowSummary {
  const magnitude = magnitudeOf(item);
  const full = (item.displayName ?? '').trim();
  // Solo se quita la cifra entre paréntesis que repite la potencia del equipo («(10.0Kw)»).
  const withoutPower = full.replace(/\s*\(\s*(\d+(?:[.,]\d+)?)\s*([a-z]+)\s*\)/gi, (found, value: string, unit: string) =>
    magnitude.value !== undefined && magnitude.written.test(unit) && Math.abs(Number(value.replace(',', '.')) - magnitude.value) < 0.05 ? '' : found);
  const title = withoutPower.replace(TYPE_PREFIX, '').trim() || full;
  const brand = item.brand?.trim();
  return {
    title,
    power: magnitude.value ? `${magnitude.value} ${magnitude.unit}` : '',
    tags: typeTags(item),
    brand: brand && !brandInName(brand, title) ? brand : undefined,
  };
}

/** Índice al que mueve una tecla en la lista (`-1` es el buscador), o `null` si la tecla no navega. */
export function listNavigation(key: string, index: number, count: number): number | null {
  if (!count) return null;
  if (key === 'ArrowDown') return Math.min(index + 1, count - 1);
  if (key === 'ArrowUp') return Math.max(index - 1, -1);
  if (index < 0) return null;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return null;
}
