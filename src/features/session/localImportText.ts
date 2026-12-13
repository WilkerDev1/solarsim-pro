import type { LocalImportCounts, LocalImportOffer } from '../../store/sync/localImport';
import type { LocalArchiveStatus } from '../../store/slices/localImportSlice';

/** Textos de la importación de lo guardado sin cuenta: los comparten el diálogo y Ajustes. */
export type LocalImportSummary = LocalImportOffer;

const count = (amount: number, one: string, many: string) => `${amount} ${amount === 1 ? one : many}`;

/** Lo principal de lo que hay: propuestas; sin ellas, cotizaciones; sin ellas, clientes. */
export function localItemsText({ projects, quotations, clients }: LocalImportCounts): string {
  if (projects) return count(projects, 'propuesta', 'propuestas');
  return quotations ? count(quotations, 'cotización', 'cotizaciones') : count(clients, 'cliente', 'clientes');
}
const principal = (counts: LocalImportCounts) => counts.projects || counts.quotations || counts.clients;
export const offerSubject = (counts: LocalImportCounts): string => `${localItemsText(counts)} ${principal(counts) === 1 ? 'local' : 'locales'}`;
export const importResultText = (counts: LocalImportCounts): string =>
  principal(counts) ? `${localItemsText(counts)} ${counts.projects || counts.quotations ? (principal(counts) === 1 ? 'importada' : 'importadas') : (principal(counts) === 1 ? 'importado' : 'importados')}` : 'No quedaba nada por importar';

/** Dónde está lo archivado, para Ajustes. Vacío: hay algo por importar y el botón lo dice. */
export function localArchiveText(status: LocalArchiveStatus, canImport: boolean): string {
  if (status.kind === 'there') return 'ya en Electsun';
  if (status.kind === 'unverified') return 'falta verificar tu cuenta con Electsun';
  if (status.kind === 'pending') return status.account ? `pendiente de subir con la cuenta de ${status.account}` : 'pendiente de subir';
  return canImport ? '' : 'tu cuenta es de solo lectura y no puede importar';
}

export const COPIED_WITH_TEXT = 'Van con su historial y con las carpetas, los equipos y los clientes que usan. Si Electsun ya tiene el mismo equipo, cliente o carpeta, se usa el suyo; los precios escritos en cada propuesta no cambian. Se emiten con la marca de Electsun. La papelera no se copia.';
export const QUOTATIONS_TEXT = 'Entran como borrador, con sus plantillas y firmas, y reciben un número nuevo de Electsun al sincronizar. El número anterior queda en la copia archivada. Las anuladas no se copian.';
export const LOCAL_ARCHIVE_TEXT = 'Lo que se guardó en este equipo antes de iniciar sesión. Importar lo copia a Electsun a tu nombre; el original queda aquí. Exportar descarga las propuestas, los clientes, las cotizaciones y sus carpetas; no el historial, los PDF adjuntos ni el catálogo.';
