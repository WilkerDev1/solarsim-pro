/**
 * Propuestas guardadas en este equipo sin cuenta (espacio `local`). Una instalación anterior sin sesión las tiene en el
 * espacio activo; al iniciar sesión pasan, intactas, al archivo `organizationWorkspaces.local`. La puerta de acceso ofrece
 * exportar una copia `.json` con el formato de respaldo de siempre («Exportar todo», `type: 'projects_backup'`, que el
 * importador acepta): exportar no las asigna a ninguna organización ni las borra. Copiarlas a Electsun es un paso explícito
 * (`src/store/sync/localImport.ts`).
 */
import type { ProjectFolder, ProjectSimulation } from '../../types';
import type { ClientRecord } from '../../types/client';
import type { QuotationRecord } from '../../types/quotation';
import type { QuotationSignature, QuotationTemplate } from '../../types/quotationLibrary';
import type { SimulationStore } from '../../store/types';
import { defaultQuotationSignature } from '../../../shared/quotations';
import { stampForIssuer } from '../quotations/issuer';
import { libraryInUse, withOwnStamps } from '../../store/sync/localImportLibrary';
import { CLIENT_VERSION } from '../../services/clientIdentity';

export interface LocalWorkspaceBackup {
  projects: ProjectSimulation[];
  clients: ClientRecord[];
  quotations: QuotationRecord[];
  /** Solo las que usan esas propuestas y cotizaciones. */
  folders: ProjectFolder[];
  /** Firmas, sello y plantillas que usan esas cotizaciones: un borrador solo guarda su id, no su imagen. */
  signatures: QuotationSignature[];
  templates: QuotationTemplate[];
}

/** Propuestas (sin las de la papelera), clientes, cotizaciones, y carpetas, firmas y plantillas en uso del espacio `local`, esté activo o archivado. */
export function localWorkspaceBackup(state: Pick<SimulationStore, 'workspaceScope' | 'projects' | 'clients' | 'quotations' | 'quotationLibrary' | 'companies' | 'folders' | 'organizationWorkspaces'>): LocalWorkspaceBackup {
  const source = state.workspaceScope === 'local' ? state : state.organizationWorkspaces?.local;
  const projects = (source?.projects ?? []).filter((project) => !project.isDeleted);
  // El membrete no va en el archivo: cada cotización nombra el sello que imprime y ese sello va con las firmas.
  const { quotations, signatures } = withOwnStamps(source?.quotations ?? [], source?.quotationLibrary?.signatures?.items ?? [], ({ issuer }) => stampForIssuer(source?.companies ?? [], issuer));
  const used = new Set([...projects, ...quotations].map((document) => document.folderId));
  const templates = source?.quotationLibrary?.templates?.items ?? [];
  const library = libraryInUse(quotations, signatures, templates);
  // Al restaurar cambian las fechas, que desempatan dos predeterminadas: en el archivo solo lo es la que se imprime.
  const defaults = new Set(['signature', 'stamp'].map((kind) => defaultQuotationSignature(signatures, kind as 'signature' | 'stamp')?.id));
  return {
    projects, clients: source?.clients ?? [], quotations, folders: (source?.folders ?? []).filter((folder) => used.has(folder.id)),
    signatures: signatures.filter((item) => library.signatures.has(item.id)).map((item) => (item.isDefault && !defaults.has(item.id) ? { ...item, isDefault: false } : item)),
    templates: templates.filter((item) => library.templates.has(item.id)),
  };
}

/** Mismo sobre que «Exportar todo» (`exportAllProjectsAsJSON`), con los clientes, las cotizaciones (y su biblioteca en uso) y las carpetas locales al lado. */
export function localBackupPayload(backup: LocalWorkspaceBackup, exportedAt = new Date().toISOString()) {
  return {
    app: 'SolarSim Pro',
    version: CLIENT_VERSION,
    exportedAt,
    type: 'projects_backup' as const,
    totalProjects: backup.projects.length,
    projects: backup.projects,
    clients: backup.clients,
    quotations: backup.quotations,
    folders: backup.folders,
    signatures: backup.signatures,
    templates: backup.templates,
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

/** «Exportar copia (.json)» de lo guardado sin cuenta: la puerta, la oferta de importación y Ajustes. */
export function downloadLocalBackup(state: Parameters<typeof localWorkspaceBackup>[0]): void {
  const exportedAt = new Date().toISOString();
  downloadJsonFile(localBackupFileName(exportedAt), localBackupPayload(localWorkspaceBackup(state), exportedAt));
}
