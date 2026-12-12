import type { ProjectSimulation } from '../../types';

/** Por debajo de los topes de `POST /api/sync/push` (200 propuestas, 20 MiB): cientos de pendientes suben por partes. */
export const PUSH_BATCH_PROJECTS = 100;
export const PUSH_BATCH_CHARS = 8_000_000;

/**
 * Lotes de envío, cada propuesta después de la que nombra en `proposalLink`: la API ordena dentro de un lote, pero rechaza un
 * padre que aún no tiene. El tamaño se mide antes de compactar imágenes: es una cota.
 */
export function projectPushBatches(projects: readonly ProjectSimulation[]): string[][] {
  const pending = new Map(projects.map((project) => [project.id, project]));
  const ordered: ProjectSimulation[] = [];
  const visit = (project: ProjectSimulation) => {
    if (!pending.delete(project.id)) return;
    const parent = pending.get(project.proposalLink?.parentId ?? '');
    if (parent) visit(parent);
    ordered.push(project);
  };
  projects.forEach(visit);
  const batches: string[][] = [];
  let size = 0;
  for (const project of ordered) {
    const chars = ordered.length > 1 ? JSON.stringify(project).length : 0;
    const last = batches.at(-1);
    if (last && last.length < PUSH_BATCH_PROJECTS && size + chars <= PUSH_BATCH_CHARS) { last.push(project.id); size += chars; }
    else { batches.push([project.id]); size = chars; }
  }
  return batches;
}
