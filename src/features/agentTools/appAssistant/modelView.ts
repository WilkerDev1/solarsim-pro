/**
 * Lo que el MODELO recibe de una respuesta de herramienta. La tarjeta de cambios de la interfaz se sigue armando con la
 * respuesta completa (`changeCardInputFromResponse`); al modelo le llega sin las tarjetas, sin el texto de error escrito para
 * la persona (`error.userMessage`) y sin la contabilidad interna de los grupos de equipos, que el resumen `proposal.equipment`
 * ya dice en corto (precio, `priceSource`, `supplierName`).
 */
import type { AssistantToolResponse } from './toolset';

/** Campos de un grupo que escribe la app sola al elegir equipo o proveedor: identificador y procedencia del precio. */
const GROUP_BOOKKEEPING = /^specs\.(?:panels|inverters|batteries)\[\d+\]\.(?:id|priceSource|genericPriceInfo|selectedSupplierInfo)$/;

export const isBookkeepingPath = (path: string): boolean => GROUP_BOOKKEEPING.test(path);

export function responseForModel(response: AssistantToolResponse): Omit<AssistantToolResponse, 'cards'> {
  const { cards: _cards, ...rest } = response;
  // El texto de la tarjeta de error es para la persona: el modelo ya tiene `message` y `errors`, con su pista.
  const { userMessage: _shown, ...error } = rest.error ?? { code: '', message: '' };
  const body = rest.error ? { ...rest, error } : rest;
  return body.changes.some((change) => isBookkeepingPath(change.path))
    ? { ...body, changes: body.changes.filter((change) => !isBookkeepingPath(change.path)) }
    : body;
}
