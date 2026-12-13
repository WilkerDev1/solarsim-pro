import { PLACEHOLDER_COMPANY_NAME, RETIRED_COMPANY_NAMES } from './factoryTexts';

/** Los dos nombres de un membrete: razón social (`name`) y nombre comercial. */
export interface IssuerNames {
  name: string;
  commercialName?: string;
}

/** Nombre a mostrar del emisor: el comercial y, si está vacío, la razón social (docs/COMPANY_CENTER.md). */
export const issuerDisplayName = (issuer: IssuerNames): string => issuer.commercialName?.trim() || issuer.name;

/** El nombre de marcador de fábrica («Mi empresa»): nunca es un nombre propio, esté donde esté. */
export const isPlaceholderCompanyName = (name: string | undefined): boolean => name?.trim() === PLACEHOLDER_COMPANY_NAME;

/**
 * Un nombre guardado igual a la razón social del membrete, al que sembró el producto o al marcador «Mi empresa» es la
 * copia automática que se hizo al crear la propuesta o la plantilla, no una personalización: se muestra el nombre vigente
 * del membrete.
 */
export const isInheritedIssuerName = (stored: string, legalName: string | undefined): boolean =>
  RETIRED_COMPANY_NAMES.includes(stored) || (!!legalName?.trim() && stored.trim() === legalName.trim())
  || isPlaceholderCompanyName(stored);

/**
 * Marca de un enlace publicado (`calculationSnapshot.issuerSchema`) cuyos datos del emisor llegan resueltos: vacío es
 * «quitado». Los enlaces sin ella son anteriores a 2.19.0 y el visor los enseña con la regla de entonces.
 */
export const PUBLISHED_ISSUER_SCHEMA = 1;
