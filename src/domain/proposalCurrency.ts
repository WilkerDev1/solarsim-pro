/**
 * Moneda de los montos de una propuesta para las operaciones del asistente. Puro: sin store ni reloj.
 *
 * Los montos se guardan en US$ (precio del kWh, costos unitarios, mano de obra por kWp, extras) y unos pocos en RD$ (cargo por
 * uso de la red, liquidación anual); la unidad de cada campo está en el registro (`projectFields.ts`, `fieldUnit`). El usuario
 * dicta muchas veces en pesos: aquí se convierte EN LA APP, con la tasa efectiva del propio lote, en vez de pedirle la división al
 * modelo. La tasa sale siempre de `resolveAssumptions` (ADR 0003): la del lote si este la fija, si no la de la propuesta.
 */
import type { ProjectSimulation } from '../types';
import { resolveAssumptions } from '../../shared/assumptions';
import { PROJECT_FIELDS, fieldCurrency, fieldUnit, findProjectField, readPath, parseFieldPath } from './projectFields';

export const OPERATION_CURRENCIES = ['DOP', 'USD'] as const;
/** Moneda en que viene el monto de una operación (`set`, `upsert_item`); sin ella, la del campo. */
export type OperationCurrency = (typeof OPERATION_CURRENCIES)[number];
export const isOperationCurrency = (value: unknown): value is OperationCurrency =>
  typeof value === 'string' && (OPERATION_CURRENCIES as readonly string[]).includes(value);

const RATE_PATHS = ['specs.dopExchangeRate', 'rates.usdExchangeRate'] as const;

/**
 * Tasa RD$/US$ efectiva de un lote: la que el propio lote escribe (en cualquier posición), si no la de la propuesta. Un valor
 * del lote que no sirve (0, texto) se resuelve como al leerlo guardado: la transacción lo rechazará de todos modos.
 */
export function batchDopRate(project: ProjectSimulation, writes: readonly { path?: unknown; value?: unknown }[]): number {
  const written = (path: string) => writes.find((write) => write?.path === path);
  const [specsRate, ratesRate] = RATE_PATHS.map(written);
  return resolveAssumptions({
    ...project,
    specs: specsRate ? { ...project.specs, dopExchangeRate: specsRate.value as number } : project.specs,
    rates: ratesRate ? { ...project.rates, usdExchangeRate: ratesRate.value as number } : project.rates,
  }).dopExchangeRate;
}

/**
 * Decimales de un monto en US$: 4 en precios por unidad (por kWh, W o kWp, y el precio unitario de un equipo o de un extra, que
 * se multiplica por la cantidad), 2 en totales.
 */
export const usdDecimals = (unit: string | undefined, unitPrice = false): number => (unitPrice || unit?.includes('/') ? 4 : 2);
const round = (value: number, decimals: number) => Math.round((value + Number.EPSILON) * 10 ** decimals) / 10 ** decimals;
const money = (value: number, decimals: number, max = decimals) => value.toLocaleString('en-US', { minimumFractionDigits: Math.min(decimals, max), maximumFractionDigits: max });
/** Decimales con que se ESCRIBE un monto en US$: los 4 de siempre en precios por kWh o por W, 2 en lo demás (más si los tiene). */
const shownDecimals = (unit: string | undefined) => (unit === 'US$/kWh' || unit === 'US$/W' ? 4 : 2);
/** «por kWh», «por kWp»… de una unidad `US$/kWh`; nada si el monto no es por unidad. */
const per = (unit: string | undefined) => (unit?.includes('/') ? ` por ${unit.slice(unit.indexOf('/') + 1)}` : '');
/** La etiqueta del registro sin la unidad entre paréntesis (ya va en la cuenta). */
const plainLabel = (label: string) => label.replace(/\s*\([^)]*(?:USD|RD\$)[^)]*\)/g, '').trim();

export interface CurrencyConversion {
  amountUSD: number;
  /** La cuenta, para el aviso del resultado: «RD$ 23.00 ÷ 61.1 = US$ 0.3764 por kWh». */
  account: string;
}

/**
 * Un monto en RD$ pasado a US$ con `rate`, redondeado según la unidad del campo (`unitPrice`: es un precio unitario). Por debajo
 * de US$ 1 conserva 4 cifras significativas: un monto positivo nunca queda en 0 (RD$ 0,25 por unidad son US$ 0,004092, no 0,00)
 * ni pierde el total al multiplicarlo por la cantidad.
 */
export function dopToUsd(amountDOP: number, rate: number, unit?: string, unitPrice = false): CurrencyConversion {
  const exact = amountDOP / rate;
  const base = usdDecimals(unit, unitPrice);
  const decimals = exact > 0 && exact < 1 ? Math.min(12, Math.max(base, 3 - Math.floor(Math.log10(exact)))) : base;
  const amountUSD = round(exact, decimals);
  return { amountUSD, account: `RD$ ${money(amountDOP, 2)} ÷ ${rate} = US$ ${money(amountUSD, shownDecimals(unit), Math.max(decimals, shownDecimals(unit)))}${per(unit)}` };
}

export type FieldCurrencyResult =
  /** `notes`: la cuenta de cada conversión; `converted`: las rutas de los montos que se convirtieron. */
  | { ok: true; value: unknown; notes: string[]; converted: string[] }
  | { ok: false; message: string };

/** De dónde sale lo que el valor no trae: lo guardado y, si el lote lo fija, el tipo de un descuento por su fila. */
export interface CurrencyScope {
  project?: ProjectSimulation;
  discountType?: (index: number) => unknown;
}

const DISCOUNT_VALUE = /^financials\.customDiscounts\[(\d+)\]\.value$/;
const DISCOUNT_VALUE_FIELD = 'financials.customDiscounts[].value';
const isUnitPricePath = (path: string) => /\.unitPriceUSD$/.test(path);
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const amount = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const sameText = (a: unknown, b: unknown) => typeof a === 'string' && typeof b === 'string' && a.trim().toLowerCase() === b.trim().toLowerCase();
const percentageMessage = (name: string) =>
  `«${name}» es porcentual: su valor es un %, no un monto, y currency no aplica. Envía el % sin currency; para un monto fijo en pesos, pásalo a tipo fixed en el mismo cambio y deja currency "DOP".`;

/** Lo que un descuento porcentual responde a un monto en pesos (para `upsert_discount`, que no pasa por una ruta). */
export const percentageDiscountMessage = (description: string | undefined) => percentageMessage(description?.trim() || 'El descuento');

/**
 * Una lista entera (`financials.customItems`, `financials.customDiscounts`, `specs.panels`…) dictada en pesos: se convierte cada
 * monto en US$ de cada fila. Una fila ya guardada que vuelve con su mismo monto está en US$ y no se divide otra vez: solo lo que
 * el lote escribe (fila nueva o monto distinto) viene en la moneda indicada. El valor de un descuento es dinero solo si es fijo.
 */
function rowsInUsd(path: string, rows: readonly unknown[], rate: number, scope: CurrencyScope): { value: unknown[]; notes: string[]; converted: string[] } {
  const stored = scope.project ? readPath(scope.project, parseFieldPath(path) ?? []) : undefined;
  const storedRows = (Array.isArray(stored) ? stored : []).filter(isRecord);
  const byPosition = path.startsWith('specs.');
  const notes: string[] = [];
  const converted: string[] = [];
  const value = rows.map((row, index) => {
    if (!isRecord(row)) return row;
    // Un equipo se reconoce por lo que es (catálogo o modelo), no por su sitio: la lista puede venir reordenada o recortada.
    const named = typeof row.catalogItemId === 'string' || typeof row.brandModel === 'string';
    const previous = (typeof row.id === 'string' ? storedRows.find((s) => s.id === row.id) : undefined)
      ?? (!byPosition ? storedRows.find((s) => sameText(s.description, row.description))
        : named ? storedRows.find((s) => (typeof row.catalogItemId === 'string' && s.catalogItemId === row.catalogItemId) || sameText(s.brandModel, row.brandModel))
        : storedRows[index]);
    const name = String(row.description ?? row.brandModel ?? previous?.description ?? previous?.brandModel ?? `#${index + 1}`);
    const next = { ...row };
    for (const [key, sent] of Object.entries(row)) {
      const field = `${path}[].${key}`;
      const isMoney = field === DISCOUNT_VALUE_FIELD ? (row.type ?? previous?.type ?? 'fixed') === 'fixed' : fieldCurrency(field) === 'USD';
      // Sin cambios = ya está en US$ (también si vuelve redondeado a centavos). Un % guardado no es un monto reutilizable.
      const wasMoney = field !== DISCOUNT_VALUE_FIELD || (previous?.type ?? 'fixed') === 'fixed';
      const kept = previous?.[key];
      if (!isMoney || !amount(sent) || (wasMoney && amount(kept) && Math.abs(kept - sent) < 0.005)) continue;
      const usd = dopToUsd(sent, rate, fieldUnit(field) ?? 'US$', isUnitPricePath(field));
      next[key] = usd.amountUSD;
      notes.push(`«${name}»: ${usd.account}.`);
      converted.push(`${path}[${index}].${key}`);
    }
    return next;
  });
  return { value, notes, converted };
}

/**
 * El valor de un `set` con `currency`, en la moneda del campo. `DOP` sobre un monto en US$ se divide entre la tasa (con la
 * cuenta en `notes`); sobre una lista con montos, cada monto de cada fila (`rowsInUsd`); sobre el valor de un descuento, solo si
 * es de monto fijo (uno porcentual se rechaza diciéndolo); sobre un campo que ya va en RD$ queda igual; solo lo que no contiene
 * dinero pide quitar `currency`. `USD` es lo que el campo ya espera, salvo en los pocos campos en RD$, donde se rechaza con el
 * monto en pesos calculado. Una ruta que no está en el registro pasa tal cual: el error de la ruta lo da la transacción.
 */
export function valueInFieldCurrency(path: string, value: unknown, currency: unknown, rate: number, scope: CurrencyScope = {}): FieldCurrencyResult {
  if (!isOperationCurrency(currency)) return { ok: false, message: 'currency debe ser "DOP" o "USD".' };
  const same: FieldCurrencyResult = { ok: true, value, notes: [], converted: [] };
  const def = findProjectField(path);
  if (!def) return same;
  const unit = fieldUnit(path);
  const field = fieldCurrency(path);
  const label = plainLabel(def.label);
  if (currency === 'USD') {
    if (field !== 'DOP' || !amount(value)) return same;
    return { ok: false, message: `«${label}» va en ${unit}: US$ ${money(value, 2, 4)} × ${rate} = RD$ ${money(round(value * rate, 2), 2)}; envía ese monto sin currency.` };
  }
  if (field === 'DOP') return same;
  const discount = DISCOUNT_VALUE.exec(path);
  if (discount) {
    const index = Number(discount[1]);
    const row = scope.project?.financials?.customDiscounts?.[index];
    // Sin la fila guardada, la ruta no existe: el error lo da la transacción.
    if (!row || !amount(value)) return same;
    if ((scope.discountType?.(index) ?? row.type) === 'percentage') return { ok: false, message: percentageMessage(row.description || label) };
    const usd = dopToUsd(value, rate, 'US$');
    return { ok: true, value: usd.amountUSD, notes: [`«${row.description || label}»: ${usd.account}.`], converted: [path] };
  }
  if (def.type === 'list') {
    const hasMoney = `${def.path}[].value` === DISCOUNT_VALUE_FIELD || PROJECT_FIELDS.some((other) => other.path.startsWith(`${def.path}[].`) && fieldCurrency(other.path) === 'USD');
    if (hasMoney) return Array.isArray(value) ? { ok: true, ...rowsInUsd(path, value, rate, scope) } : same;
  }
  if (field !== 'USD') return { ok: false, message: `currency "DOP" solo convierte montos en US$: «${label}» no es un monto${unit ? ` (va en ${unit})` : ''}. Quita currency.` };
  if (!amount(value)) return same;
  const usd = dopToUsd(value, rate, unit, isUnitPricePath(path));
  return { ok: true, value: usd.amountUSD, notes: [`${label}: ${usd.account}.`], converted: [path] };
}

/**
 * Pista para un error de rango en un monto en US$: si el valor enviado, leído como RD$, cae dentro del rango del campo, casi
 * seguro venía en pesos. Devuelve la frase con la conversión ya hecha, o `null` si no aplica. `edits` es el lote enviado (de él
 * salen el valor y, si la fija, la tasa). `converted`: los montos que el lote ya convirtió desde pesos; en esos no hay pista
 * (sería dividir dos veces).
 */
export function pesoHintForRangeError(
  project: ProjectSimulation, edits: readonly { path: string; value: unknown }[], errorPath: string, converted: readonly string[] = [],
): string | null {
  const def = findProjectField(errorPath);
  if (converted.includes(errorPath)) return null;
  if (!def || def.type !== 'number' || def.max === undefined || fieldCurrency(errorPath) !== 'USD') return null;
  const tokens = parseFieldPath(errorPath);
  if (!tokens) return null;
  // El valor puede venir en su ruta o dentro de la lista que lo contiene (`specs.panels` con el costo de una fila).
  let sent: unknown;
  for (const edit of edits) {
    const editTokens = parseFieldPath(edit.path);
    if (!editTokens || editTokens.length > tokens.length || !editTokens.every((token, i) => token === tokens[i])) continue;
    sent = readPath(edit.value, tokens.slice(editTokens.length));
    break;
  }
  if (typeof sent !== 'number' || !Number.isFinite(sent) || sent <= def.max) return null;
  const rate = batchDopRate(project, edits);
  const { amountUSD } = dopToUsd(sent, rate, fieldUnit(errorPath));
  const below = def.exclusiveMin ? amountUSD <= (def.min ?? 0) : amountUSD < (def.min ?? 0);
  if (below || amountUSD > def.max) return null;
  return `¿Está en RD$? Con la tasa ${rate} serían US$ ${amountUSD}: reenvía ese valor o usa currency "DOP".`;
}
