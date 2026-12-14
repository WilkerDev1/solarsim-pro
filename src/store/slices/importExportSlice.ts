import { safeFileBase, safeFileName } from '../../../shared/fileName';
import { resolveBatteryDodPct, resolveBatteryEfficiencyPct } from '../../../shared/projectDefaults';
import { assumptionFields } from '../../../shared/assumptions';
import { createProjectId } from '../../utils/projectId';
import { commercialCopy } from '../../../shared/proposalCommercial';
import { isProposalLink } from '../../../shared/proposalLinks';
import { projectMutationMetadata } from '../sync/projectMutation';
import { SimulationSlice, ImportExportSlice, SimulationStore } from '../types';
import { LegacyProjectSpecs, ProjectFolder, ProjectSimulation } from '../../types';
import { BENCHMARK_LEGACY_SPECS, BENCHMARK_PROJECT } from '../../engine/referenceCase';
import { normalizeIncomingSpecs } from '../../domain/projectEdit';
import { generateNextProjectSequence, generateDuplicateProjectIdentifiers } from '../initialData';
import { downloadJsonFile } from '../../features/session/localWorkspaceBackup';
import { isWriterRole } from '../../../shared/permissions';
import { validateQuotationContent, validateQuotationSignature, validateQuotationTemplate, type LibraryValidation } from '../../../shared/quotations';
import { validateClientInput } from '../../../shared/clients';
import type { ClientRecord } from '../../types/client';
import type { QuotationRecord } from '../../types/quotation';
import { importLocalWorkspace, joinCopies } from '../sync/localImport';
import { captureWorkspace, workspaceScope } from '../sync/organizationWorkspace';
import { QUOTATION_REFERENCES, mapReferences } from '../sync/workspaceReferences';

/**
 * Espejo escalar de DOD/eficiencia de un proyecto importado. Con grupos, sale del grupo principal (sin dato propio: DOD del motor
 * y eficiencia vacía, nunca el 80 % del caso de referencia ni un escalar obsoleto); sin grupos, del escalar del archivo.
 */
function importedBatteryMirror(specs: Partial<LegacyProjectSpecs> | undefined): Pick<LegacyProjectSpecs, 'batteryDOD' | 'batteryEfficiencyPct'> {
  const primary = specs?.batteries?.[0];
  if (specs?.batteries?.length) {
    const efficiency = primary?.efficiencyPct;
    return {
      batteryDOD: resolveBatteryDodPct(primary?.dodPct),
      batteryEfficiencyPct: efficiency !== undefined && resolveBatteryEfficiencyPct(efficiency) === efficiency ? efficiency : undefined,
    };
  }
  return { batteryDOD: resolveBatteryDodPct(specs?.batteryDOD), batteryEfficiencyPct: specs?.batteryEfficiencyPct };
}

const listed = (jsonData: any, key: 'quotations' | 'clients' | 'folders' | 'signatures' | 'templates'): any[] => (Array.isArray(jsonData?.[key]) ? jsonData[key] : []);
/** El archivo trae algo más que propuestas («Exportar copia (.json)» de lo guardado sin cuenta). */
const hasExtras = (jsonData: any): boolean => (['quotations', 'clients', 'folders'] as const).some((key) => listed(jsonData, key).length > 0);

/** Una carpeta del archivo con lo que la API admite, o nada. */
function fileFolder(raw: any, now: string): ProjectFolder[] {
  const name = typeof raw?.name === 'string' ? raw.name.trim() : '';
  if (typeof raw?.id !== 'string' || !raw.id || raw.id.length > 64 || !name || name.length > 255) return [];
  return [{
    id: raw.id, name, createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : now, visibility: raw.visibility === 'private' ? 'private' : 'public', hideFromGeneral: raw.hideFromGeneral === true,
    ...(typeof raw.color === 'string' && /^#[a-fA-F0-9]{6}$/.test(raw.color) ? { color: raw.color } : {}),
    ...(typeof raw.description === 'string' ? { description: raw.description.slice(0, 4000) } : {}),
  }];
}

/** Enlace de cada variante con su original si los dos vienen en el archivo; fuera los que no llevan a nada y los circulares. */
function fileLinks(projects: readonly ProjectSimulation[], importedAs: ReadonlyMap<string, string>): Map<string, ProjectSimulation['proposalLink']> {
  const links = new Map(projects.filter((project) => isProposalLink(project.proposalLink)).map((project) => [project.id, project.proposalLink!]));
  const circular = (id: string) => {
    const seen = new Set<string>();
    for (let cursor = links.get(id)?.parentId; cursor && !seen.has(cursor); cursor = links.get(cursor)?.parentId) { if (cursor === id) return true; seen.add(cursor); }
    return false;
  };
  return new Map([...links].flatMap(([id, link]) => {
    const parentId = link.parentId && importedAs.get(link.parentId);
    return parentId && !circular(id) ? [[id, { ...link, parentId }] as const] : [];
  }));
}

/** Resultado de las cotizaciones y los clientes de un archivo, en una o varias frases. */
function extrasText(quotations: { added: number; skipped: number; unread: number }, clients: { added: number; read: number; unread: number }): string {
  const count = (n: number, one: string, many: string) => (n ? `${n} ${n === 1 ? one : many}` : '');
  const known = clients.read - clients.added;
  return [
    quotations.added ? `Se ${quotations.added === 1 ? 'importó' : 'importaron'} ${count(quotations.added, 'cotización', 'cotizaciones')} como borrador.` : '',
    count(quotations.skipped, 'cotización ya estaba o está anulada.', 'cotizaciones ya estaban o están anuladas.'),
    count(quotations.unread, 'cotización no se pudo leer.', 'cotizaciones no se pudieron leer.'),
    clients.added ? `Se ${clients.added === 1 ? 'importó' : 'importaron'} ${count(clients.added, 'cliente', 'clientes')}.` : '',
    count(known, 'cliente ya estaba.', 'clientes ya estaban.'),
    count(clients.unread, 'cliente no se pudo leer.', 'clientes no se pudieron leer.'),
  ].filter(Boolean).join(' ');
}

interface RestoredFile {
  /** Las propuestas, sin nombrar un cliente o una carpeta que no existen. */
  projects: ProjectSimulation[];
  patch: Partial<SimulationStore>;
  /** Qué pasó con las cotizaciones y los clientes; `null`: el archivo no trae. */
  extras: { success: boolean; message: string } | null;
}

const positive = (value: unknown): number | undefined => (typeof value === 'number' && value > 0 ? value : undefined);

export const createImportExportSlice: SimulationSlice<ImportExportSlice> = (set, get) => {
  type ImportResult = ReturnType<ImportExportSlice['importProjectsFromJSON']>;
  /** `restored`: lo demás del archivo, que entra en la misma escritura; sin él, las propuestas no entraron. */
  const importProjects = (jsonData: any): ImportResult & { restored?: RestoredFile } => {
    try {
      let importedList: ProjectSimulation[] = [];

      // Case 1: Direct single project object
      if (jsonData && typeof jsonData === 'object' && jsonData.client && jsonData.specs && jsonData.rates) {
        importedList = [jsonData as ProjectSimulation];
      }
      // Case 2: Wrapped single project { project: { ... } }
      else if (jsonData && typeof jsonData === 'object' && jsonData.project && jsonData.project.client) {
        importedList = [jsonData.project as ProjectSimulation];
      }
      // Case 3: Array of projects
      else if (Array.isArray(jsonData)) {
        importedList = jsonData.filter((p) => p && typeof p === 'object' && p.client && p.specs && p.rates);
      }
      // Case 4: Backup object { projects: [ ... ] }
      else if (jsonData && typeof jsonData === 'object' && Array.isArray(jsonData.projects)) {
        importedList = jsonData.projects.filter((p: any) => p && typeof p === 'object' && p.client && p.specs && p.rates);
      }

      if (importedList.length === 0) {
        return {
          success: false,
          message: 'El archivo JSON no contiene una estructura de proyecto válida de SolarSim Pro.',
          count: 0,
        };
      }

      // Sanitize each project to guarantee complete numeric integrity and valid defaults
      importedList = importedList.map((raw) => {
      // ADR 0003 (d): el dato del archivo si existe; si falta, la constante compartida (los ajustes del usuario no entran).
      const assumptions = assumptionFields(raw);
      return {
        ...BENCHMARK_PROJECT,
        ...raw,
        id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : createProjectId(),
        createdAt: raw.createdAt || new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        status: raw.status || 'Draft',
        client: {
          ...BENCHMARK_PROJECT.client,
          ...(raw.client || {}),
          name: typeof raw.client?.name === 'string' ? raw.client.name.trim() : 'Cliente Importado',
          projectId: raw.client?.projectId || 'SP-2026-001',
          quoteNumber: raw.client?.quoteNumber || 'C-0001',
          quoteValidityDays: assumptions.client.quoteValidityDays,
        },
        // Un archivo heredado (espejo) o nuevo (grupos) queda solo con grupos; la migración no cambia los resultados.
        specs: normalizeIncomingSpecs({
          ...BENCHMARK_LEGACY_SPECS,
          ...(raw.specs || {}),
          // El 80 % del caso de referencia no es un default: sin DOD válido, el del proyecto es el del motor.
          // El espejo escalar sale del grupo principal; sin dato propio, DOD del motor y eficiencia sin dato.
          ...importedBatteryMirror(raw.specs),
          // Supuestos: el dato del archivo o la constante compartida; el 14 %, el 0.5 %, el $/W y $/kWp del caso de referencia no son un default.
          ...assumptions.specs,
          // Sin modo propio el archivo es simple, como un proyecto nuevo (el modo detallado del caso de referencia no es un default).
          isDetailed: typeof raw.specs?.isDetailed === 'boolean' ? raw.specs.isDetailed : false,
          pricePerKWpUSD: raw.specs?.pricePerKWpUSD,
          // Un archivo sin grupos trae el espejo; sin cantidad o potencia válidas, el proyecto parte de 10 × 620 W.
          panelCount: positive((raw.specs as LegacyProjectSpecs | undefined)?.panelCount) ?? 10,
          panelPowerW: positive((raw.specs as LegacyProjectSpecs | undefined)?.panelPowerW) ?? 620,
        }),
        rates: {
          ...BENCHMARK_PROJECT.rates,
          ...(raw.rates || {}),
          ...assumptions.rates,
          energyCostPerKWh: typeof raw.rates?.energyCostPerKWh === 'number' && raw.rates.energyCostPerKWh > 0 ? raw.rates.energyCostPerKWh : 0.20,
        },
        financials: (() => {
          const rawFin = raw.financials || {};
          const fin = {
            ...rawFin,
            applyLey5707: rawFin.applyLey5707 !== undefined ? rawFin.applyLey5707 : true,
            applyITBISExemption: rawFin.applyITBISExemption !== undefined ? rawFin.applyITBISExemption : true,
            ...assumptions.financials,
            customItems: Array.isArray(rawFin.customItems) ? rawFin.customItems : [],
          };
          delete (fin as any).customITBISSavedUSD;
          delete (fin as any).customLey5707CreditUSD;
          delete (fin as any).customCostUSD;
          return fin;
        })(),
        monthlyConsumption: Array.isArray(raw.monthlyConsumption) && raw.monthlyConsumption.length === 12
          ? raw.monthlyConsumption.map((v: any) => typeof v === 'number' && !isNaN(v) && v >= 0 ? v : 1000)
          : [...BENCHMARK_PROJECT.monthlyConsumption],
        customization: {
          ...BENCHMARK_PROJECT.customization,
          ...(raw.customization || {}),
        },
      };
      });

      const currentProjects = get().projects;

      // If a SINGLE project is imported, check for ID / quote conflict to offer Option C modal
      if (importedList.length === 1) {
        const incoming = importedList[0];
        const conflicting = currentProjects.find(
          (p) =>
            p.id === incoming.id ||
            (p.client?.projectId && incoming.client?.projectId && p.client.projectId.trim().toLowerCase() === incoming.client.projectId.trim().toLowerCase()) ||
            (p.client?.quoteNumber && incoming.client?.quoteNumber && p.client.quoteNumber.trim().toLowerCase() === incoming.client.quoteNumber.trim().toLowerCase())
        );

        if (conflicting) {
          let reason = '';
          if (conflicting.client?.projectId?.trim().toLowerCase() === incoming.client?.projectId?.trim().toLowerCase()) {
            reason = `El ID de Proyecto "${incoming.client.projectId}" ya está registrado por "${conflicting.client.name}".`;
          } else if (conflicting.client?.quoteNumber?.trim().toLowerCase() === incoming.client?.quoteNumber?.trim().toLowerCase()) {
            reason = `El N° de Cotización "${incoming.client.quoteNumber}" ya está registrado por "${conflicting.client.name}".`;
          } else {
            reason = `El proyecto ya existe en tu catálogo ("${conflicting.client.name}").`;
          }

          set({
            pendingImportConflict: {
              incomingProject: incoming,
              conflictingProject: conflicting,
              reason,
              ...(hasExtras(jsonData) ? { backup: jsonData } : {}),
            },
          });

          return {
            success: true,
            message: 'Se detectó un conflicto de ID. Selecciona cómo deseas importarlo.',
            count: 1,
          };
        }
      }

      // If no conflict or multiple projects in backup, process directly with unique IDs
      const existingIds = new Set(currentProjects.map((p) => p.id));
      const incoming: ProjectSimulation[] = [];
      const importedAs = new Map<string, string>();

      for (const proj of importedList) {
        let finalId = proj.id;
        if (!finalId || existingIds.has(finalId)) {
          finalId = createProjectId("proj-imported");
        }
        existingIds.add(finalId);
        importedAs.set(proj.id, finalId);

        const currentUser = get().syncSettings?.currentUser;
        incoming.push({
          ...proj,
          commercial: commercialCopy(proj, currentUser || undefined),
          proposalLink: undefined,
          id: finalId,
          updatedAt: new Date().toISOString(),
          organizationId: currentUser?.organizationId,
          syncServerUrl: currentUser ? get().syncSettings.serverUrl.trim().replace(/\/+$/, '') : undefined,
          version: 1,
          baseVersion: 0,
          syncStatus: currentUser ? 'pending' : 'local_only',
        });
      }

      // En la misma escritura que las propuestas: una sincronización nunca las sube con un enlace sin destino.
      const links = fileLinks(importedList, importedAs);
      importedList.forEach((proj, index) => { if (links.has(proj.id) && importedAs.get(proj.id) === incoming[index].id) incoming[index].proposalLink = links.get(proj.id); });
      const restored = restoreFile(jsonData, incoming, importedAs);
      const processedProjects = restored.projects;
      const newProjectsList = [...processedProjects, ...currentProjects];
      const firstImportedId = processedProjects[0].id;

      set({
        ...restored.patch,
        projects: newProjectsList,
        activeProjectId: firstImportedId,
        activeView: 'simulator',
        saveFeedbackMessage: `¡${processedProjects.length} ${
          processedProjects.length === 1 ? 'proyecto importado' : 'proyectos importados'
        } con éxito!`,
      });
      const imported = get().projects.find((p) => p.id === firstImportedId);
      if (imported) get().activateUndoJournal(imported); // la importada empieza con su propia base de deshacer

      if (get().syncSettings.autoSyncEnabled && get().syncSettings.authToken) {
        get().triggerAutoSync(true);
      }

      setTimeout(() => set({ saveFeedbackMessage: null }), 4000);

      return {
        success: true,
        message: `Se importaron ${processedProjects.length} proyecto(s) correctamente.`,
        count: processedProjects.length,
        restored,
      };
    } catch (err: any) {
      console.error('Error importing project JSON:', err);
      return {
        success: false,
        message: `Error al procesar el archivo: ${err?.message || 'Formato inválido'}`,
        count: 0,
      };
    }
  };

  /**
   * Lo que acompaña a las propuestas en «Exportar copia (.json)» de lo guardado sin cuenta: cotizaciones, clientes y carpetas en
   * uso, con las reglas de su importación (`importLocalWorkspace`): mismo id, borrador sin número, sin enlaces rotos y sin
   * tocar lo que ya está. Vale para cualquier archivo: una propuesta nunca queda apuntando a un cliente o una carpeta que aquí
   * no existen. `importedAs`: id en el archivo → id con el que entra la propuesta, para que sus cotizaciones la sigan.
   * Con las cotizaciones vienen las firmas, el sello y las plantillas que usan.
   */
  const restoreFile = (jsonData: any, incoming: ProjectSimulation[], importedAs: ReadonlyMap<string, string>): RestoredFile => {
    const state = get(), user = state.syncSettings.currentUser;
    const writer = user && isWriterRole(user.role) ? user : null;
    const now = new Date().toISOString();
    const raw = { quotations: listed(jsonData, 'quotations'), clients: listed(jsonData, 'clients') };
    const own = (item: any) => (item && typeof item.id === 'string' && item.id.trim() ? { id: item.id as string, createdAt: typeof item.createdAt === 'string' ? item.createdAt : now, updatedAt: now } : null);
    const quotations = !writer ? [] : raw.quotations.flatMap((item): QuotationRecord[] => {
      const base = own(item), content = validateQuotationContent(item);
      if (!base || !content.ok) return [];
      const quotation: QuotationRecord = { ...content.value, ...base, number: null, version: 0, baseVersion: 0, createdById: writer.id, createdBy: writer.name };
      return [mapReferences(quotation, QUOTATION_REFERENCES, (entity, id) => (entity === 'project' ? importedAs.get(id) ?? id : id))];
    });
    const clients = !writer ? [] : raw.clients.flatMap((item): ClientRecord[] => {
      const base = own(item), content = validateClientInput(item);
      return base && content.ok ? [{ ...content.value, ...base }] : [];
    });
    // Firmas, sello y plantillas de esas cotizaciones. Un archivo anterior no los trae: sus borradores entran sin firma.
    const shelf = <C extends object>(key: 'signatures' | 'templates', validate: (item: unknown) => LibraryValidation<C>) => ({
      items: !writer ? [] : listed(jsonData, key).flatMap((item) => {
        const base = own(item), content = validate(item);
        return base && content.ok ? [{ ...content.value, ...base, version: 0, baseVersion: 0, createdById: writer.id, createdBy: writer.name }] : [];
      }),
      changes: {}, deletions: [], cursor: null,
    });
    const quotationLibrary = { signatures: shelf('signatures', validateQuotationSignature), templates: shelf('templates', validateQuotationTemplate) };
    const folders = !writer ? [] : listed(jsonData, 'folders').flatMap((item) => fileFolder(item, now));
    // De las propuestas solo se resuelve a qué cliente y carpeta llevan; el resto ya lo decidió `importProjects`.
    const linkOf = (index: number) => `enlaces|${index}`;
    const links = incoming.map(({ clientId, folderId }, index) => ({ id: linkOf(index), clientId, folderId }) as ProjectSimulation);
    const { workspace, copies, quotations: added } = importLocalWorkspace(
      { ...captureWorkspace(state), projects: [...incoming, ...state.projects] }, { projects: links, quotations, clients, folders, quotationLibrary },
      { libraryInUseOnly: true, scope: workspaceScope(state.syncSettings), serverUrl: state.syncSettings.serverUrl, user: user ?? { id: '', name: '', email: '', organizationId: '' } },
    );
    const linked = new Map(workspace.projects.map((project) => [project.id, project]));
    links.forEach(({ id }) => { delete copies[id]; });
    return {
      projects: incoming.map((project, index) => ({ ...project, clientId: linked.get(linkOf(index))?.clientId, folderId: linked.get(linkOf(index))?.folderId })),
      patch: writer ? {
        quotations: workspace.quotations, quotationChanges: workspace.quotationChanges, clients: workspace.clients, clientChanges: workspace.clientChanges,
        folders: workspace.folders, folderChanges: workspace.folderChanges,
        quotationLibrary: workspace.quotationLibrary, // también la firma fijada en una cotización emitida
        localImport: { ...state.localImport, copies: joinCopies(state.localImport.copies, copies) },
      } : {},
      extras: !raw.quotations.length && !raw.clients.length ? null : !writer
        ? { success: false, message: `${raw.quotations.length ? (raw.clients.length ? 'Las cotizaciones y los clientes' : 'Las cotizaciones') : 'Los clientes'} del archivo no se importaron: hace falta una cuenta que pueda editar.` }
        : { success: quotations.length + clients.length > 0, message: extrasText({ added, skipped: quotations.length - added, unread: raw.quotations.length - quotations.length }, { added: workspace.clients.length - state.clients.length, read: clients.length, unread: raw.clients.length - clients.length }) },
    };
  };

  return {
  pendingImportConflict: null,

  exportProjectAsJSON: (id?: string) => {
    const targetId = id || get().activeProjectId;
    const project = get().projects.find((p) => p.id === targetId) || get().getActiveProject();
    if (!project) return;

    const exportPayload = {
      app: 'SolarSim Pro',
      version: '2.19.1',
      exportedAt: new Date().toISOString(),
      type: 'single_project',
      project,
    };

    const clientName = safeFileBase((project.client.name || '').slice(0, 80)) || 'Proyecto';
    const projId = project.client.projectId || 'SP-2026';
    const filename = safeFileName(`SolarSim - ${clientName} - ${projId}`, 'json');

    downloadJsonFile(filename, exportPayload);

    set({ saveFeedbackMessage: `¡Proyecto "${project.client.name}" exportado como JSON!` });
    setTimeout(() => set({ saveFeedbackMessage: null }), 3500);
  },

  exportAllProjectsAsJSON: () => {
    const { projects } = get();
    const exportPayload = {
      app: 'SolarSim Pro',
      version: '2.19.1',
      exportedAt: new Date().toISOString(),
      type: 'projects_backup',
      totalProjects: projects.length,
      projects,
    };

    const dateStr = new Date().toISOString().split('T')[0];
    const filename = `SolarSim_Pro_Backup_Proyectos_${dateStr}.json`;

    downloadJsonFile(filename, exportPayload);

    set({ saveFeedbackMessage: `¡Respaldo de ${projects.length} proyectos exportado!` });
    setTimeout(() => set({ saveFeedbackMessage: null }), 3500);
  },

  importProjectsFromJSON: (jsonData: any) => {
    const { restored, ...projects } = importProjects(jsonData);
    // Con un choque por resolver, el resto del archivo espera a saber a qué propuesta queda unido.
    if (projects.success && !restored) return projects;
    // Sin propuestas, el archivo puede traer solo cotizaciones o clientes.
    const { patch, extras } = restored ?? restoreFile(jsonData, [], new Map());
    if (!extras) return projects;
    if (!restored) {
      set(patch);
      if (get().syncSettings.autoSyncEnabled && get().syncSettings.authToken) get().triggerAutoSync(true);
    }
    return {
      success: projects.success || extras.success,
      message: [projects.success ? projects.message : '', extras.message].filter(Boolean).join(' '),
      count: projects.count,
    };
  },

  resolveImportConflict: (strategy) => {
    const conflict = get().pendingImportConflict;
    if (!conflict) return;

    const { incomingProject, conflictingProject } = conflict;
    const currentProjects = get().projects;
    const currentUser = get().syncSettings?.currentUser;
    let updatedProjects: ProjectSimulation[] = [];
    let targetActiveId = '';
    let toastMsg = '';

    if (strategy === 'next_sequence') {
      const nextSeq = generateNextProjectSequence(currentProjects);
      const newId = createProjectId("proj-imported");
      const newProj: ProjectSimulation = {
        ...incomingProject,
        commercial: commercialCopy(incomingProject, currentUser || undefined),
        proposalLink: undefined,
        id: newId,
        updatedAt: new Date().toISOString(),
        organizationId: currentUser?.organizationId,
          syncServerUrl: currentUser ? get().syncSettings.serverUrl.trim().replace(/\/+$/, '') : undefined,
          version: 1,
          baseVersion: 0,
          syncStatus: currentUser ? 'pending' : 'local_only',
        client: {
          ...incomingProject.client,
          projectId: nextSeq.projectId,
          quoteNumber: nextSeq.quoteNumber,
        },
      };
      updatedProjects = [newProj, ...currentProjects];
      targetActiveId = newId;
      toastMsg = `¡Proyecto importado con nuevo ID asignado (${nextSeq.projectId})!`;
    } else if (strategy === 'overwrite') {
      const updatedProj: ProjectSimulation = {
        ...incomingProject,
        // Importing technical content must not replace destination-owned history or links.
        commercial: conflictingProject.commercial,
        proposalLink: conflictingProject.proposalLink,
        id: conflictingProject.id,
        updatedAt: new Date().toISOString(),
        organizationId: conflictingProject.organizationId,
        syncServerUrl: conflictingProject.syncServerUrl,
        version: conflictingProject.version,
        ...projectMutationMetadata(conflictingProject, get().syncSettings),
      };
      updatedProjects = currentProjects.map((p) => (p.id === conflictingProject.id ? updatedProj : p));
      targetActiveId = conflictingProject.id;
      toastMsg = `¡Proyecto "${incomingProject.client.name}" sobrescrito con éxito!`;
    } else if (strategy === 'copy_version') {
      const newId = createProjectId("proj-imported");
      const dupIdentifiers = generateDuplicateProjectIdentifiers(incomingProject, currentProjects);
      const newProj: ProjectSimulation = {
        ...incomingProject,
        commercial: commercialCopy(incomingProject, currentUser || undefined),
        proposalLink: undefined,
        id: newId,
        updatedAt: new Date().toISOString(),
        organizationId: currentUser?.organizationId,
          syncServerUrl: currentUser ? get().syncSettings.serverUrl.trim().replace(/\/+$/, '') : undefined,
          version: 1,
          baseVersion: 0,
          syncStatus: currentUser ? 'pending' : 'local_only',
        client: {
          ...incomingProject.client,
          name: dupIdentifiers.cleanName,
          projectId: dupIdentifiers.projectId,
          quoteNumber: dupIdentifiers.quoteNumber,
        },
      };
      updatedProjects = [newProj, ...currentProjects];
      targetActiveId = newId;
      toastMsg = `¡Proyecto importado como versión (${newProj.client.projectId})!`;
    }

    const { projects: [target], patch, extras } = restoreFile(conflict.backup, updatedProjects.filter((p) => p.id === targetActiveId), new Map([[incomingProject.id, targetActiveId]]));
    // Al sobrescribir, la propuesta conserva su cliente y su carpeta si los del archivo no existen aquí.
    const kept = strategy === 'overwrite' ? { clientId: target.clientId ?? conflictingProject.clientId, folderId: target.folderId ?? conflictingProject.folderId } : {};
    set({
      ...patch,
      projects: updatedProjects.map((p) => (p.id === targetActiveId ? { ...target, ...kept } : p)),
      activeProjectId: targetActiveId,
      activeView: 'simulator',
      pendingImportConflict: null,
      saveFeedbackMessage: extras ? `${toastMsg} ${extras.message}` : toastMsg,
    });
    // Sobrescribir cambia el contenido: el diario anterior se descarta (también si era la propuesta abierta).
    if (strategy === 'overwrite') get().forgetUndoJournal(targetActiveId);
    const imported = get().projects.find((p) => p.id === targetActiveId);
    if (imported) get().activateUndoJournal(imported);

    if (get().syncSettings.autoSyncEnabled && get().syncSettings.authToken) {
      get().triggerAutoSync(true);
    }

    setTimeout(() => set({ saveFeedbackMessage: null }), 4000);
  },

  cancelImportConflict: () => {
    set({ pendingImportConflict: null });
  },
  };
};
