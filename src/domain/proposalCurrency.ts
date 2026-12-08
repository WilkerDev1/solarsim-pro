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
import { fieldCurrency, fieldUnit, findProjectField, readPath, parseFieldPath } from './projectFields';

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

/** Decimales de un monto en US$ según su unidad: 4 en precios por kWh o por W (son céntimos), 2 en el resto. */
export const usdDecimals = (unit: string | undefined): number => (unit === 'US$/kWh' || unit === 'US$/W' ? 4 : 2);
const round = (value: number, decimals: number) => Math.round((value + Number.EPSILON) * 10 ** decimals) / 10 ** decimals;
const money = (value: number, decimals: number) => value.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
/** «por kWh», «por kWp»… de una unidad `US$/kWh`; nada si el monto no es por unidad. */
const per = (unit: string | undefined) => (unit?.includes('/') ? ` por ${unit.slice(unit.indexOf('/') + 1)}` : '');
/** La etiqueta del registro sin la unidad entre paréntesis (ya va en la cuenta). */
const plainLabel = (label: string) => label.replace(/\s*\([^)]*(?:USD|RD\$)[^)]*\)/g, '').trim();

export interface CurrencyConversion {
  amountUSD: number;
  /** La cuenta, para el aviso del resultado: «RD$ 23.00 ÷ 61.1 = US$ 0.3764 por kWh». */
  account: string;
}

/** Un monto en RD$ pasado a US$ con `rate`, redondeado según la unidad del campo. */
export function dopToUsd(amountDOP: number, rate: number, unit?: string): CurrencyConversion {
  const decimals = usdDecimals(unit);
  const amountUSD = round(amountDOP / rate, decimals);
  return { amountUSD, account: `RD$ ${money(amountDOP, 2)} ÷ ${rate} = US$ ${money(amountUSD, decimals)}${per(unit)}` };
}

export type FieldCurrencyResult =
  | { ok: true; value: unknown; note?: string }
  | { ok: false; message: string };

/**
 * El valor de un `set` con `currency`, en la moneda del campo. `DOP` sobre un monto en US$ se divide entre la tasa (con la
 * cuenta en `note`); sobre un campo que ya va en RD$ queda igual; sobre lo que no es dinero se rechaza. `USD` es lo que el campo
 * ya espera, salvo en los pocos campos en RD$, donde se rechaza con el monto en pesos calculado. Una ruta que no está en el
 * registro pasa tal cual: el error de la ruta lo da la transacción.
 */
export function valueInFieldCurrency(path: string, value: unknown, currency: unknown, rate: number): FieldCurrencyResult {
  if (!isOperationCurrency(currency)) return { ok: false, message: 'currency debe ser "DOP" o "USD".' };
  const def = findProjectField(path);
  if (!def) return { ok: true, value };
  const unit = fieldUnit(path);
  const field = fieldCurrency(path);
  const label = plainLabel(def.label);
  if (currency === 'USD') {
    if (field !== 'DOP' || typeof value !== 'number' || !Number.isFinite(value)) return { ok: true, value };
    return { ok: false, message: `«${label}» va en ${unit}: US$ ${money(value, usdDecimals(unit))} × ${rate} = RD$ ${money(round(value * rate, 2), 2)}; envía ese monto sin currency.` };
  }
  if (field === 'DOP') return { ok: true, value };
  if (field !== 'USD') return { ok: false, message: `currency "DOP" solo convierte montos en US$: «${label}» no es un monto${unit ? ` (va en ${unit})` : ''}. Quita currency.` };
  if (typeof value !== 'number' || !Number.isFinite(value)) return { ok: true, value };
  const converted = dopToUsd(value, rate, unit);
  return { ok: true, value: converted.amountUSD, note: `${label}: ${converted.account}.` };
}

/**
 * Pista para un error de rango en un monto en US$: si el valor enviado, leído como RD$, cae dentro del rango del campo, casi
 * seguro venía en pesos. Devuelve la frase con la conversión ya hecha, o `null` si no aplica. `edits` es el lote enviado (de él
 * salen el valor y, si la fija, la tasa).
 */
export function pesoHintForRangeError(project: ProjectSimulation, edits: readonly { path: string; value: unknown }[], errorPath: string): string | null {
  const def = findProjectField(errorPath);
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
