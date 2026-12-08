/**
 * `get_tariffs` del asistente de la app: la misma referencia tarifaria que la herramienta compartida
 * (`buildAITariffContext`), pero filtrada. El pliego entero pesa unos 19 KB y se pagaba en cada ronda del turno; casi siempre
 * hace falta una sola tarifa. Sin filtro devuelve el índice (qué distribuidoras y códigos hay) y con `distributor` y/o
 * `tariffCode`, solo esas filas con su cargo por uso de la red y los avisos que les tocan. La declaración compartida
 * (`shared/agentTools/`) no cambia: esta es la del conjunto `app-assistant` (`definitions.ts`).
 */
import { tariffMatrixKey } from '../../../../shared/tariffRules';
import type { GlobalTariffMatrix } from '../../../types/tariffs';
import { buildAITariffContext } from '../../../utils/aiTariffContext';
import { store, type NativeHandler } from '../nativeTools';

type TariffContext = ReturnType<typeof buildAITariffContext>;
export interface TariffFilter { distributor?: unknown; tariffCode?: unknown }

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

/** Índice compacto: lo que hay, para pedir después solo lo que hace falta. */
export function tariffIndex(context: TariffContext) {
  return {
    resolutionCode: context.resolutionCode,
    effectiveDate: context.effectiveDate,
    distributors: context.schedules.map((s) => ({ distributor: s.distributor, tariffCodes: s.tariffs.map((t) => t.code) })),
    next: 'Pide el detalle con distributor y/o tariffCode.',
  };
}

/** Las filas pedidas; lanza con las opciones válidas si la distribuidora o el código no existen. */
export function filterTariffs(matrix: GlobalTariffMatrix, filter: TariffFilter, now = new Date()) {
  const context = buildAITariffContext(matrix, now);
  const distributor = text(filter.distributor).toUpperCase();
  const code = text(filter.tariffCode);
  if (!distributor && !code) return tariffIndex(context);
  const known = context.schedules.map((s) => s.distributor as string);
  if (distributor && !known.includes(distributor)) throw new Error(`Distribuidora no reconocida «${distributor.slice(0, 40)}»: usa una de ${known.join(', ')}.`);
  const schedules = context.schedules
    .filter((s) => !distributor || s.distributor === distributor)
    .map((s) => {
      // BTS-1, «bts 1» y BTS1 son la misma fila; en CEPM los códigos de las EDE se resuelven a su alias.
      const wanted = code ? matrix.schedules[s.distributor]?.tariffs[tariffMatrixKey(s.distributor, code)]?.code : undefined;
      return { ...s, tariffs: code ? s.tariffs.filter((t) => t.code === wanted) : s.tariffs };
    })
    .filter((s) => s.tariffs.length);
  if (!schedules.length) {
    const options = context.schedules.filter((s) => !distributor || s.distributor === distributor).map((s) => `${s.distributor}: ${s.tariffs.map((t) => t.code).join(', ')}`);
    throw new Error(`El código tarifario «${code.slice(0, 40)}» no existe${distributor ? ` para ${distributor}` : ''}. Códigos: ${options.join('; ')}.`);
  }
  // Un aviso sobre otra tarifa («EDESUR/BTS1 …») no viene al caso; los generales, sí.
  const pairs = (list: TariffContext['schedules']) => list.flatMap((s) => s.tariffs.map((t) => `${s.distributor}/${t.code}`));
  const kept = new Set(pairs(schedules));
  const others = pairs(context.schedules).filter((pair) => !kept.has(pair));
  const mentions = (warning: string, pair: string) => new RegExp(`(^|[^\\w-])${pair.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`).test(warning);
  const warnings = context.warnings.filter((w) => [...kept].some((pair) => mentions(w, pair)) || !others.some((pair) => mentions(w, pair)));
  const shown = new Set(schedules.map((s) => s.distributor));
  return {
    resolutionCode: context.resolutionCode,
    effectiveDate: context.effectiveDate,
    schedules,
    gridUseCharges: context.gridUseCharges.filter((g) => shown.has(g.distributor)),
    warnings,
  };
}

export const getTariffs: NativeHandler = async (args) => ({ data: { data: filterTariffs(store().tariffMatrix, args) } });
