import { RETIRED_COMPANY_NAMES } from './factoryTexts';

/** Los dos nombres de un membrete: razón social (`name`) y nombre comercial. */
export interface IssuerNames {
  name: string;
  commercialName?: string;
}

/** Nombre a mostrar del emisor: el comercial y, si está vacío, la razón social (docs/COMPANY_CENTER.md). */
export const issuerDisplayName = (issuer: IssuerNames): string => issuer.commercialName?.trim() || issuer.name;

/**
 * Un nombre guardado igual a la razón social del membrete, o al que sembró el producto, es la copia automática que se
 * hizo al crear la propuesta o la plantilla, no una personalización: se muestra el nombre vigente del membrete.
 */
export const isInheritedIssuerName = (stored: string, legalName: string | undefined): boolean =>
  RETIRED_COMPANY_NAMES.includes(stored) || (!!legalName?.trim() && stored.trim() === legalName.trim());
