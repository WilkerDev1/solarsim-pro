// Formulario único de oferta, resumen del precio automático, motivos de solo lectura y nombre sugerido
// (src/features/equipmentPrices/offerForm.ts): la lógica que comparten el modal de precios, la vista Proveedores y el
// editor del equipo.
import assert from 'node:assert/strict';
import { offerObservations } from '../../shared/equipmentPrices';
import type { EquipmentSupplierPrice, SolarEquipmentItem } from '../types/equipment';
import {
  buildOffer,
  draftFromOffer,
  offerUsdEquivalent,
  switchOfferCurrency,
  priceSummary,
  readOnlyReason,
  suggestedEquipmentName,
  validateOfferDraft,
} from '../features/equipmentPrices/offerForm';

const offer = (patch: Partial<EquipmentSupplierPrice> = {}): EquipmentSupplierPrice => ({
  id: 'sp-a', supplierName: 'Dist A', priceUSD: 100, currency: 'USD', stockStatus: 'in_stock', updatedAt: '2026-11-01T00:00:00.000Z', source: 'manual', ...patch,
});
const peso = offer({ id: 'sp-p', supplierName: 'Pesos SRL', priceUSD: 96.67, currency: 'DOP', priceDOP: 5800, sku: 'EP-1', notes: 'Pallet' });

// --- Borrador desde una oferta: los RD$ se editan en RD$ con la tasa implícita de la oferta. -----------------------
assert.deepEqual(draftFromOffer(undefined, 60.5), { supplierName: '', currency: 'USD', amount: '', rate: '60.5', stockStatus: 'in_stock', sku: '', notes: '' });
assert.deepEqual(draftFromOffer(peso, 62), { supplierName: 'Pesos SRL', currency: 'DOP', amount: '5800', rate: '60', stockStatus: 'in_stock', sku: 'EP-1', notes: 'Pallet' });
assert.equal(draftFromOffer(offer({ stockStatus: undefined }), 60).stockStatus, 'consult', 'una oferta sin disponibilidad se lee como Consultar');

// --- Validación: proveedor, precio > 0, tasa > 0 en RD$, proveedor repetido. ---------------------------------------
const others = [offer(), peso];
const check = (patch: Partial<ReturnType<typeof draftFromOffer>>, editingId?: string) =>
  validateOfferDraft({ ...draftFromOffer(undefined, 60), supplierName: 'Nuevo', amount: '10', ...patch }, others, editingId);
assert.deepEqual(check({ supplierName: '  ' }), { ok: false, field: 'supplierName', error: 'Escribe el nombre del proveedor.' });
assert.deepEqual(check({ amount: '0' }), { ok: false, field: 'amount', error: 'Escribe un precio mayor que cero.' });
assert.deepEqual(check({ amount: 'abc' }), { ok: false, field: 'amount', error: 'Escribe un precio mayor que cero.' });
assert.deepEqual(check({ currency: 'DOP', rate: '0' }), { ok: false, field: 'rate', error: 'Escribe la tasa RD$ por US$ (mayor que cero).' });
assert.deepEqual(check({ supplierName: ' dist  A ' }), { ok: false, field: 'supplierName', error: 'Dist A ya tiene una oferta para este equipo.', existingId: 'sp-a' });
assert.equal(check({ supplierName: 'Dist A' }, 'sp-a').ok, true, 'editar la propia oferta no es duplicado');
assert.equal(check({}).ok, true);

// --- Construir la oferta: USD directo; RD$ convertido con la tasa; nunca pierde los RD$ al editar. ------------------
const now = '2026-12-03T12:00:00.000Z';
assert.deepEqual(buildOffer({ ...draftFromOffer(undefined, 60), supplierName: ' Nuevo ', amount: '12.5', sku: ' X1 ' }, undefined, now), {
  supplierName: 'Nuevo', priceUSD: 12.5, currency: 'USD', stockStatus: 'in_stock', sku: 'X1', updatedAt: now, source: 'manual',
});
assert.deepEqual(buildOffer({ ...draftFromOffer(undefined, 60), supplierName: 'P', currency: 'DOP', amount: '6000', rate: '60' }, undefined, now), {
  supplierName: 'P', priceUSD: 100, currency: 'DOP', priceDOP: 6000, stockStatus: 'in_stock', updatedAt: now, source: 'manual',
});
// Editar solo las notas de una oferta en RD$: mismo precio y mismos RD$ (sin registro de precio falso).
const notesOnly = buildOffer({ ...draftFromOffer(peso, 60), notes: 'Otra nota' }, peso, now);
assert.equal(notesOnly.priceUSD, 96.67, 'mismo importe y tasa: el USD guardado no se recalcula');
assert.equal(notesOnly.priceDOP, 5800);
assert.equal(notesOnly.currency, 'DOP');
assert.equal(notesOnly.id, 'sp-p');
assert.deepEqual(offerObservations({ id: 'eq', supplierPrices: [peso] }, { id: 'eq', supplierPrices: [notesOnly] }), [], 'no price record for a notes-only edit');
// Cambiar el importe en RD$ sí cambia el precio (y genera registro).
const repriced = buildOffer({ ...draftFromOffer(peso, 60), amount: '6000' }, peso, now);
assert.equal(repriced.priceDOP, 6000);
assert.equal(repriced.priceUSD, 100);
assert.equal(offerObservations({ id: 'eq', supplierPrices: [peso] }, { id: 'eq', supplierPrices: [repriced] }).length, 1);
// Pasar de RD$ a USD quita los RD$.
const toUsd = buildOffer({ ...draftFromOffer(peso, 60), currency: 'USD', amount: '97' }, peso, now);
assert.equal(toUsd.priceDOP, undefined);
assert.equal(toUsd.currency, 'USD');
// Una oferta de la IA editada a mano pasa a «manual» solo si cambió el precio.
const scanned = offer({ source: 'ai_scan' });
assert.equal(buildOffer({ ...draftFromOffer(scanned, 60), notes: 'n' }, scanned, now).source, 'ai_scan');
assert.equal(buildOffer({ ...draftFromOffer(scanned, 60), amount: '101' }, scanned, now).source, 'manual');
assert.equal(offerUsdEquivalent({ ...draftFromOffer(undefined, 60), currency: 'DOP', amount: '5800', rate: '60' }), 96.67);
assert.equal(offerUsdEquivalent({ ...draftFromOffer(undefined, 60), currency: 'DOP', amount: '', rate: '60' }), null);

// --- Cambiar de moneda convierte el importe escrito con la tasa (no reinterpreta el número). --------------------------
const usdDraft = { ...draftFromOffer(undefined, 60), amount: '2300' };
assert.equal(switchOfferCurrency(usdDraft, 'DOP').amount, '138000');
assert.equal(switchOfferCurrency(switchOfferCurrency(usdDraft, 'DOP'), 'USD').amount, '2300');
assert.equal(switchOfferCurrency({ ...usdDraft, amount: '' }, 'DOP').amount, '', 'sin importe no hay nada que convertir');
assert.equal(switchOfferCurrency({ ...usdDraft, currency: 'DOP', amount: '5800', rate: '0' }, 'USD').amount, '5800', 'sin tasa válida no convierte');
assert.equal(switchOfferCurrency(usdDraft, 'USD'), usdDraft, 'misma moneda: el mismo borrador');
assert.equal(switchOfferCurrency({ ...usdDraft, currency: 'DOP', amount: '100', rate: '61' }, 'USD').amount, '1.64');

// --- Resumen del precio automático (el mismo resolvedor que las propuestas). -----------------------------------------
const item = (offers: EquipmentSupplierPrice[], preferredSupplierId?: string) => ({ id: 'eq', supplierPrices: offers, preferredSupplierId });
const generic = { priceUSD: 95, observedAt: '2026-08-30T12:00:00.000Z', observationId: 'po-00000000-0000-4000-8000-000000000001' };
assert.deepEqual(priceSummary(item([offer(), offer({ id: 'sp-b', supplierName: 'Dist B', priceUSD: 90 })]), generic), {
  kind: 'cheapest', priceUSD: 90, supplierName: 'Dist B', offerId: 'sp-b', label: 'Oferta disponible más económica', unusable: 0,
});
assert.deepEqual(priceSummary(item([offer(), offer({ id: 'sp-b', supplierName: 'Dist B', priceUSD: 90 })], 'sp-a'), null), {
  kind: 'preferred', priceUSD: 100, supplierName: 'Dist A', offerId: 'sp-a', label: 'Oferta preferida', unusable: 0,
});
assert.deepEqual(priceSummary(item([offer({ stockStatus: 'out_of_stock' }), offer({ id: 'sp-b', supplierName: 'Dist B', priceUSD: 90 })], 'sp-a'), null), {
  kind: 'cheapest', priceUSD: 90, supplierName: 'Dist B', offerId: 'sp-b', label: 'Oferta disponible más económica', unusable: 1,
  note: 'La oferta preferida (Dist A) está agotada o sin precio: se usa la más económica disponible.',
});
assert.deepEqual(priceSummary(item([offer({ stockStatus: 'out_of_stock' })]), generic), {
  kind: 'generic', priceUSD: 95, label: 'Precio genérico (sin proveedor)', unusable: 1,
});
assert.deepEqual(priceSummary(item([]), null), { kind: 'none', label: 'Sin precio', unusable: 0 });

// --- Motivo de solo lectura: siempre el concreto. -------------------------------------------------------------------
const serverUrl = 'https://srv.invalid';
const state = (role: string, extra: Record<string, unknown> = {}) => ({
  syncSettings: { serverUrl, currentUser: { id: 'u', name: 'U', email: 'u@x.invalid', role, organizationId: 'org-a' } }, equipmentConflicts: {}, ...extra,
}) as never;
const own = { id: 'eq-own', organizationId: 'org-a', syncServerUrl: serverUrl } as SolarEquipmentItem;
assert.equal(readOnlyReason(state('EDITOR'), own), null);
assert.equal(readOnlyReason({ syncSettings: { serverUrl: '', currentUser: null }, equipmentConflicts: {} } as never, { id: 'eq' } as SolarEquipmentItem), null, 'modo local: editable');
assert.equal(readOnlyReason(state('LECTOR'), own), 'Tu rol es Lector: puedes consultar precios, no cambiarlos.');
assert.equal(readOnlyReason(state('EDITOR'), { ...own, organizationId: 'org-b' }), 'Este equipo es de otra organización: solo lectura.');
assert.equal(readOnlyReason(state('EDITOR'), { ...own, syncServerUrl: 'https://otro.invalid' }), 'Este equipo es de otro servidor: solo lectura.');
assert.equal(
  readOnlyReason(state('EDITOR'), { id: 'eq-mod-cs-590', organizationId: 'org-electsun-default' } as SolarEquipmentItem),
  'Equipo de referencia compartido: puedes fijar su precio genérico, no sus ofertas.',
);
assert.equal(readOnlyReason(state('EDITOR', { equipmentConflicts: { 'eq-own': {} } }), own), 'Hay un conflicto de sincronización pendiente en este equipo: resuélvelo en el catálogo para editar sus ofertas.');

// --- Nombre sugerido (formato del catálogo). ------------------------------------------------------------------------
assert.equal(suggestedEquipmentName({ type: 'panel', brand: 'Canadian Solar', modelSeries: 'CS6.1-72TB-590', powerW: 590 }), 'Módulos Canadian Solar CS6.1-72TB-590 (590W)');
assert.equal(suggestedEquipmentName({ type: 'inverter', brand: 'Deye', modelSeries: 'SUN-8K', powerKW: 8 }), 'Inversor Deye SUN-8K (8 kW)');
assert.equal(suggestedEquipmentName({ type: 'battery', brand: 'Pylontech', modelSeries: 'US5000', capacityKWh: 4.8 }), 'Batería Pylontech US5000 (4.8 kWh)');
assert.equal(suggestedEquipmentName({ type: 'panel', brand: '  ', modelSeries: '', powerW: undefined }), '');
assert.equal(suggestedEquipmentName({ type: 'panel', brand: 'JA', modelSeries: '', powerW: 605 }), 'Módulos JA (605W)');

console.log('testOfferForm: ok');
