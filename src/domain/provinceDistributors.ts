/**
 * Distribuidora por provincia: la tabla única (pura) que usan la fábrica de propuestas nuevas, «Nueva simulación», el dock y el
 * asistente. Fuentes oficiales, con enlaces y fecha, en `docs/DISTRIBUIDORAS_POR_PROVINCIA.md` (Ministerio de Energía y Minas,
 * las propias distribuidoras y CEPM). Si una concesión cambia, se cambia aquí y allí.
 *
 * Precedencia al nacer una propuesta (`resolveDistributor`): lo que dice el usuario o la factura; la de Ajustes si sirve en esa
 * provincia; la principal de la provincia. Nunca toca lo guardado: si la provincia de una propuesta cambia a una donde su
 * distribuidora no da servicio, `distributorMismatch` lo dice y quien llama avisa y ofrece el cambio.
 */
import { RD_PROVINCES } from '../data/rdProvinces';
import type { UtilityDistributor } from '../types/tariffs';

const NORTE: readonly UtilityDistributor[] = ['EDENORTE'];
const SUR: readonly UtilityDistributor[] = ['EDESUR'];
const ESTE: readonly UtilityDistributor[] = ['EDEESTE'];

/** Por nombre de `RD_PROVINCES`; la primera es la principal. */
export const PROVINCE_DISTRIBUTORS: Readonly<Record<string, readonly UtilityDistributor[]>> = {
  'Santo Domingo / Distrito Nacional': ['EDEESTE', 'EDESUR'],
  'La Altagracia (Punta Cana / Higüey)': ['EDEESTE', 'CEPM'],
  'Santiago': NORTE, 'La Vega': NORTE, 'Duarte (San Francisco de Macorís)': NORTE, 'Puerto Plata': NORTE,
  'Espaillat (Moca)': NORTE, 'María Trinidad Sánchez (Nagua)': NORTE, 'Monseñor Nouel (Bonao)': NORTE, 'Sánchez Ramírez (Cotuí)': NORTE,
  'Valverde (Mao)': NORTE, 'Santiago Rodríguez': NORTE, 'Monte Cristi': NORTE, 'Samaná': NORTE,
  'Hermanas Mirabal (Salcedo)': NORTE, 'Dajabón': NORTE,
  'San Cristóbal': SUR, 'San José de Ocoa': SUR, 'Azua': SUR, 'San Juan (San Juan de la Maguana)': SUR,
  'Elías Piña (Comendador)': SUR, 'Baoruco (Neyba)': SUR, 'Independencia (Jimaní)': SUR, 'Barahona': SUR,
  'Pedernales': SUR, 'Peravia (Baní)': SUR,
  'Monte Plata': ESTE, 'Hato Mayor': ESTE, 'San Pedro de Macorís': ESTE, 'El Seibo': ESTE,
  'La Romana': ESTE,
};

/** Dónde está cada una cuando comparten provincia, para decir qué se asumió. */
const SHARED_AREAS: Readonly<Record<string, Partial<Record<UtilityDistributor, string>>>> = {
  'Santo Domingo / Distrito Nacional': {
    EDEESTE: 'al este de la av. Máximo Gómez, Santo Domingo Este y Norte, Boca Chica y Guerra', EDESUR: 'al oeste de la av. Máximo Gómez y Santo Domingo Oeste',
  },
  'La Altagracia (Punta Cana / Higüey)': { EDEESTE: 'Higüey y el resto de la provincia', CEPM: 'Punta Cana, Bávaro, Verón y Macao' },
};

/** Las que dan servicio en la provincia (la principal, primero). Una provincia que no está en la tabla no se adivina: lista vacía. */
export const distributorsForProvince = (province: string | undefined): readonly UtilityDistributor[] => (province && PROVINCE_DISTRIBUTORS[province]) || [];

export interface DistributorResolution {
  distributor: UtilityDistributor;
  /** `requested`: la dijo el usuario o la factura; `settings`: la de Ajustes; `province`: la principal de la provincia. */
  reason: 'requested' | 'settings' | 'province';
  /** Las otras que también sirven en la provincia (vacío si la pidieron o si no hay duda). */
  alternatives: UtilityDistributor[];
}

/** `province`: la que se indicó. Sin ella manda la pareja de Ajustes: el usuario no ha dicho dónde es. */
export function resolveDistributor(input: { requested?: UtilityDistributor; province?: string; settings?: UtilityDistributor }): DistributorResolution {
  const settings = input.settings || 'EDEESTE';
  if (input.requested) return { distributor: input.requested, reason: 'requested', alternatives: [] };
  const serving = distributorsForProvince(input.province);
  const fromSettings = !serving.length || serving.includes(settings);
  const distributor = fromSettings ? settings : serving[0];
  return { distributor, reason: fromSettings ? 'settings' : 'province', alternatives: serving.filter((d) => d !== distributor) };
}

const area = (province: string, distributor: UtilityDistributor) => {
  const where = SHARED_AREAS[province]?.[distributor];
  return where ? `${distributor} (${where})` : distributor;
};
/** Qué se asumió, cuando en la provincia sirven varias; sin duda, `null`. */
export function distributorAssumption(province: string, resolution: DistributorResolution): string | null {
  return resolution.alternatives.length
    ? `Distribuidora asumida: ${area(province, resolution.distributor)}; en ${province} también sirve ${resolution.alternatives.map((d) => area(province, d)).join(', ')}.`
    : null;
}

/** La distribuidora de la propuesta no da servicio en su provincia: cuál sí. `null` si encaja o si la provincia es desconocida. */
export function distributorMismatch(input: { province?: string; distributor?: string }): { suggested: UtilityDistributor; serving: readonly UtilityDistributor[]; message: string } | null {
  const serving = distributorsForProvince(input.province);
  const current = (input.distributor ?? '').trim().toUpperCase();
  if (!serving.length || !current || serving.includes(current as UtilityDistributor)) return null;
  return { suggested: serving[0], serving, message: `${current} no da servicio en ${input.province}: allí sirve ${serving.map((d) => area(input.province!, d)).join(' o ')}.` };
}
