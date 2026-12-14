import { ProjectSimulation } from '../types';
import { cleanClientName } from '../../shared/proposalPresentation';

export const INITIAL_PROJECTS: ProjectSimulation[] = [];

const VERSION_SUFFIX = /-(?:V|C)(\d+)$/i;
/** Número con el que termina un código, según `pattern`; 0 si no lo tiene. */
const trailingNumber = (code: string | undefined, pattern: RegExp): number => {
  const match = code?.match(pattern);
  return match ? parseInt(match[1], 10) : 0;
};
const highest = (numbers: number[], start: number): number => numbers.reduce((max, value) => Math.max(max, value), start);

export function generateNextProjectSequence(existingProjects: ProjectSimulation[], targetYear?: number): { projectId: string; quoteNumber: string } {
  const next = highest(existingProjects.flatMap(({ client }) => [client?.projectId, client?.quoteNumber].map((code) => trailingNumber(code, /(\d+)$/))), 0) + 1;
  return {
    projectId: `SP-${targetYear || new Date().getFullYear()}-${String(next).padStart(3, '0')}`,
    quoteNumber: `C-${String(next).padStart(4, '0')}`,
  };
}

export function generateDuplicateProjectIdentifiers(
  target: ProjectSimulation,
  existingProjects: ProjectSimulation[]
): { cleanName: string; projectId: string; quoteNumber: string; versionSuffix: string } {
  const projectBase = (target.client?.projectId || 'SP-2026-001').replace(VERSION_SUFFIX, '').trim();
  const quoteBase = (target.client?.quoteNumber || 'C-0001').replace(VERSION_SUFFIX, '').trim();
  const versionOf = (code: string | undefined, base: string) => (code?.startsWith(base) ? trailingNumber(code, VERSION_SUFFIX) : 0);
  const versions = existingProjects.flatMap(({ client }) => [versionOf(client?.projectId, projectBase), versionOf(client?.quoteNumber, quoteBase)]);
  const versionSuffix = `-V${highest(versions, 1) + 1}`;
  return {
    cleanName: cleanClientName(target.client?.name || 'Cliente'),
    projectId: projectBase + versionSuffix,
    quoteNumber: quoteBase + versionSuffix,
    versionSuffix,
  };
}

/** Los créditos y el costo escritos a mano son de la propuesta original: una copia o una importación los calcula. */
export function withoutCustomCredits<F extends ProjectSimulation['financials']>(financials: F): F {
  const { customITBISSavedUSD: _itbis, customLey5707CreditUSD: _ley, customCostUSD: _cost, ...rest } = financials;
  return rest as F;
}

/** Dos códigos iguales, sin contar mayúsculas ni espacios alrededor. Un código vacío no coincide con nada. */
export const sameCode = (a: string | undefined, b: string | undefined): boolean => !!a?.trim() && a.trim().toLowerCase() === b?.trim().toLowerCase();

export function findDuplicateProjectInfo(
  projectId: string,
  quoteNumber: string,
  currentInternalId: string,
  projects: ProjectSimulation[]
): { isProjectIdDuplicate: boolean; isQuoteDuplicate: boolean; duplicateProjectName?: string } {
  const others = projects.filter((p) => p.id !== currentInternalId);
  const byProjectId = others.filter((p) => sameCode(projectId, p.client?.projectId));
  const byQuote = others.filter((p) => sameCode(quoteNumber, p.client?.quoteNumber));
  return {
    isProjectIdDuplicate: byProjectId.length > 0,
    isQuoteDuplicate: byQuote.length > 0,
    duplicateProjectName: byProjectId[byProjectId.length - 1]?.client.name || byQuote[0]?.client.name,
  };
}
