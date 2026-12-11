/**
 * Propuestas guardadas en este equipo sin cuenta (espacio `local`). Una instalación anterior sin sesión las tiene en el
 * espacio activo; al iniciar sesión pasan, intactas, al archivo `organizationWorkspaces.local`. La puerta de acceso ofrece
 * exportar una copia `.json` con el formato de respaldo de siempre («Exportar todo», `type: 'projects_backup'`, que el
 * importador acepta): no se asignan a ninguna organización ni se borran. La importación explícita a Electsun es otra fase.
 */
import type { ProjectSimulation } from '../../types';
import type { ClientRecord } from '../../types/client';
import type { SimulationStore } from '../../store/types';
import { CLIENT_VERSION } from '../../services/clientIdentity';

export interface LocalWorkspaceBackup {
  projects: ProjectSimulation[];
  clients: ClientRecord[];
}

/** Propuestas (sin las de la papelera) y clientes del espacio `local`, esté activo o archivado. */
export function localWorkspaceBackup(state: Pick<SimulationStore, 'workspaceScope' | 'projects' | 'clients' | 'organizationWorkspaces'>): LocalWorkspaceBackup {
  const source = state.workspaceScope === 'local' ? state : state.organizationWorkspaces?.local;
  return {
    projects: (source?.projects ?? []).filter((project) => !project.isDeleted),
    clients: source?.clients ?? [],
  };
}

/** Mismo sobre que «Exportar todo» (`exportAllProjectsAsJSON`), con los clientes locales al lado. */
export function localBackupPayload(backup: LocalWorkspaceBackup, exportedAt = new Date().toISOString()) {
  return {
    app: 'SolarSim Pro',
    version: CLIENT_VERSION,
    exportedAt,
    type: 'projects_backup' as const,
    totalProjects: backup.projects.length,
    projects: backup.projects,
    clients: backup.clients,
  };
}

export function localBackupFileName(exportedAt = new Date().toISOString()): string {
  return `SolarSim_Pro_Propuestas_sin_cuenta_${exportedAt.split('T')[0]}.json`;
}

/** Texto del aviso de la puerta: «Tienes 2 propuestas guardadas en este equipo sin cuenta». */
export function localBackupNotice(count: number): string {
  return count === 1 ? 'Tienes 1 propuesta guardada en este equipo sin cuenta' : `Tienes ${count} propuestas guardadas en este equipo sin cuenta`;
}

/** Descarga un archivo JSON en el navegador o en Electron (enlace temporal con `download`). */
export function downloadJsonFile(fileName: string, payload: unknown): void {
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
