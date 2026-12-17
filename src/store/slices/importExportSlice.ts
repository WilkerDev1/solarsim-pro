import { safeFileBase, safeFileName } from '../../../shared/fileName';
import { resolveBatteryDodPct, resolveBatteryEfficiencyPct } from '../../../shared/projectDefaults';
import { assumptionFields } from '../../../shared/assumptions';
import { createProjectId } from '../../utils/projectId';
import { commercialCopy } from '../../../shared/proposalCommercial';
import { withoutLock } from '../../features/proposals/proposalLock';
import { isProposalLink } from '../../../shared/proposalLinks';
import { projectMutationMetadata } from '../sync/projectMutation';
import { SimulationSlice, ImportExportSlice, SimulationStore } from '../types';
import { LegacyProjectSpecs, ProjectFolder, ProjectSimulation } from '../../types';
import { BENCHMARK_LEGACY_SPECS, BENCHMARK_PROJECT } from '../../engine/referenceCase';
import { normalizeIncomingSpecs } from '../../domain/projectEdit';
import { generateNextProjectSequence, generateDuplicateProjectIdentifiers, sameCode, withoutCustomCredits } from '../initialData';
import { notify } from '../notify';
import { autoSync } from '../sync/collectionSync';
import { serverBase } from '../../services/clientVersionGate';
import { downloadJsonFile } from '../../features/session/localWorkspaceBackup';
import { can } from '../../../shared/permissions';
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

const isProject = (value: any): boolean => !!(value && typeof value === 'object' && value.client && value.specs && value.rates);
/** Propuestas del archivo: una suelta, una envuelta en `project`, una lista o un respaldo con `projects`. */
function projectsInFile(jsonData: any): ProjectSimulation[] {
  if (isProject(jsonData)) return [jsonData];
  if (jsonData?.project?.client) return [jsonData.project];
  const list = Array.isArray(jsonData) ? jsonData : jsonData?.projects;
  return Array.isArray(list) ? list.filter(isProject) : [];
}

/** Propuesta del archivo con integridad numérica y los valores por defecto que le falten. */
function sanitizeProject(raw: ProjectSimulation): ProjectSimulation {
  // ADR 0003 (d): el dato del archivo si existe; si falta, la constante compartida (los ajustes del usuario no entran).
  const assumptions = assumptionFields(raw);
  const now = new Date().toISOString();
  const specs = raw.specs as LegacyProjectSpecs | undefined;
  const financials = raw.financials || {};
  return {
    ...BENCHMARK_PROJECT,
    ...raw,
    id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : createProjectId(),
    createdAt: raw.createdAt || now,
    updatedAt: now,
    status: raw.status || 'Draft',
    client: {
      ...BENCHMARK_PROJECT.client,
      ...raw.client,
      name: typeof raw.client?.name === 'string' ? raw.client.name.trim() : 'Cliente Importado',
      projectId: raw.client?.projectId || 'SP-2026-001',
      quoteNumber: raw.client?.quoteNumber || 'C-0001',
      quoteValidityDays: assumptions.client.quoteValidityDays,
    },
    // Un archivo heredado (espejo) o nuevo (grupos) queda solo con grupos; la migración no cambia los resultados.
    specs: normalizeIncomingSpecs({
      ...BENCHMARK_LEGACY_SPECS,
      ...raw.specs,
      // El 80 % del caso de referencia no es un default: sin DOD válido, el del proyecto es el del motor.
      // El espejo escalar sale del grupo principal; sin dato propio, DOD del motor y eficiencia sin dato.
      ...importedBatteryMirror(raw.specs),
      // Supuestos: el dato del archivo o la constante compartida; el 14 %, el 0.5 %, el $/W y $/kWp del caso de referencia no son un default.
      ...assumptions.specs,
      // Sin modo propio el archivo es simple, como un proyecto nuevo (el modo detallado del caso de referencia no es un default).
      isDetailed: typeof specs?.isDetailed === 'boolean' ? specs.isDetailed : false,
      pricePerKWpUSD: specs?.pricePerKWpUSD,
      // Un archivo sin grupos trae el espejo; sin cantidad o potencia válidas, el proyecto parte de 10 × 620 W.
      panelCount: positive(specs?.panelCount) ?? 10,
      panelPowerW: positive(specs?.panelPowerW) ?? 620,
    }),
    rates: { ...BENCHMARK_PROJECT.rates, ...raw.rates, ...assumptions.rates, energyCostPerKWh: positive(raw.rates?.energyCostPerKWh) ?? 0.20 },
    financials: withoutCustomCredits({
      ...financials,
      applyLey5707: financials.applyLey5707 !== undefined ? financials.applyLey5707 : true,
      applyITBISExemption: financials.applyITBISExemption !== undefined ? financials.applyITBISExemption : true,
      ...assumptions.financials,
      customItems: Array.isArray(financials.customItems) ? financials.customItems : [],
    } as ProjectSimulation['financials']),
    monthlyConsumption: Array.isArray(raw.monthlyConsumption) && raw.monthlyConsumption.length === 12
      ? raw.monthlyConsumption.map((v: any) => (typeof v === 'number' && !isNaN(v) && v >= 0 ? v : 1000))
      : [...BENCHMARK_PROJECT.monthlyConsumption],
    customization: { ...BENCHMARK_PROJECT.customization, ...raw.customization },
  };
}

const positive = (value: unknown): number | undefined => (typeof value === 'number' && value > 0 ? value : undefined);

export const createImportExportSlice: SimulationSlice<ImportExportSlice> = (set, get) => {
  const syncNow = autoSync(get, () => get().triggerAutoSync(true));

  /** Una propuesta del archivo como nueva en esta cuenta: sin enlaces ni versión confirmada. */
  const asNewProject = (project: ProjectSimulation, id: string, client = project.client): ProjectSimulation => {
    const { currentUser, serverUrl } = get().syncSettings;
    return {
      // Nueva en esta cuenta: sin el bloqueo que traiga el archivo (ADR 0016).
      ...withoutLock(project),
      commercial: commercialCopy(project, currentUser || undefined),
      proposalLink: undefined,
      id,
      client,
      updatedAt: new Date().toISOString(),
      organizationId: currentUser?.organizationId,
      syncServerUrl: currentUser ? serverBase(serverUrl) : undefined,
      version: 1,
      baseVersion: 0,
      syncStatus: currentUser ? 'pending' : 'local_only',
    };
  };

  /** Escribe lo importado, abre su primera propuesta con su propia base de deshacer y la envía. */
  const openImported = (id: string, message: string, patch: Partial<SimulationStore>, replaced = false) => {
    notify(set, message, 4000, { ...patch, activeProjectId: id, activeView: 'simulator' });
    // Sobrescribir cambia el contenido: el diario anterior se descarta (también si era la propuesta abierta).
    if (replaced) get().forgetUndoJournal(id);
    const imported = get().projects.find((p) => p.id === id);
    if (imported) get().activateUndoJournal(imported);
    syncNow();
  };

  const exportFile = (filename: string, type: string, content: object, message: string) => {
    downloadJsonFile(filename, { app: 'SolarSim Pro', version: '2.21.1', exportedAt: new Date().toISOString(), type, ...content });
    notify(set, message, 3500);
  };

  type ImportResult = ReturnType<ImportExportSlice['importProjectsFromJSON']>;
  /** `restored`: lo demás del archivo, que entra en la misma escritura; sin él, las propuestas no entraron. */
  const importProjects = (jsonData: any): ImportResult & { restored?: RestoredFile } => {
    try {
      const importedList = projectsInFile(jsonData).map(sanitizeProject);
      if (!importedList.length) return { success: false, message: 'El archivo JSON no contiene una estructura de proyecto válida de SolarSim Pro.', count: 0 };
      const currentProjects = get().projects;

      // If a SINGLE project is imported, check for ID / quote conflict to offer Option C modal
      if (importedList.length === 1) {
        const [incomingProject] = importedList, { projectId, quoteNumber } = incomingProject.client;
        const sameProjectId = (p: ProjectSimulation) => sameCode(p.client?.projectId, projectId);
        const sameQuote = (p: ProjectSimulation) => sameCode(p.client?.quoteNumber, quoteNumber);
        const conflictingProject = currentProjects.find((p) => p.id === incomingProject.id || sameProjectId(p) || sameQuote(p));
        if (conflictingProject) {
          const owner = conflictingProject.client.name;
          const reason = sameProjectId(conflictingProject) ? `El ID de Proyecto "${projectId}" ya está registrado por "${owner}".`
            : sameQuote(conflictingProject) ? `El N° de Cotización "${quoteNumber}" ya está registrado por "${owner}".` : `El proyecto ya existe en tu catálogo ("${owner}").`;
          set({ pendingImportConflict: { incomingProject, conflictingProject, reason, ...(hasExtras(jsonData) ? { backup: jsonData } : {}) } });
          return { success: true, message: 'Se detectó un conflicto de ID. Selecciona cómo deseas importarlo.', count: 1 };
        }
      }

      // If no conflict or multiple projects in backup, process directly with unique IDs
      const existingIds = new Set(currentProjects.map((p) => p.id));
      const importedAs = new Map<string, string>();
      const incoming = importedList.map((project) => {
        const id = existingIds.has(project.id) ? createProjectId('proj-imported') : project.id;
        existingIds.add(id);
        importedAs.set(project.id, id);
        return asNewProject(project, id);
      });

      // En la misma escritura que las propuestas: una sincronización nunca las sube con un enlace sin destino.
      const links = fileLinks(importedList, importedAs);
      importedList.forEach(({ id }, index) => { if (links.has(id) && importedAs.get(id) === incoming[index].id) incoming[index].proposalLink = links.get(id); });
      const restored = restoreFile(jsonData, incoming, importedAs);
      const { projects } = restored, count = projects.length;
      openImported(projects[0].id, `¡${count} ${count === 1 ? 'proyecto importado' : 'proyectos importados'} con éxito!`, { ...restored.patch, projects: [...projects, ...currentProjects] });
      return { success: true, message: `Se importaron ${count} proyecto(s) correctamente.`, count, restored };
    } catch (err: any) {
      console.error('Error importing project JSON:', err);
      return { success: false, message: `Error al procesar el archivo: ${err?.message || 'Formato inválido'}`, count: 0 };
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
    // Cada colección con su propio permiso (ADR 0016): sin Clientes = Editar no se dan de alta clientes (y las propuestas
    // solo conservan los que ya existen), sin Cotizaciones = Editar no entran cotizaciones ni su biblioteca.
    const editor = (module: 'proposals' | 'quotations' | 'clients') => (user && can(user, module, 'edit') ? user : null);
    const writer = editor('proposals'), quoter = editor('quotations'), clientWriter = editor('clients');
    const folderWriter = writer ?? quoter;
    const now = new Date().toISOString();
    const raw = { quotations: listed(jsonData, 'quotations'), clients: listed(jsonData, 'clients') };
    const refused = { quotations: !quoter && raw.quotations.length > 0, clients: !clientWriter && raw.clients.length > 0 };
    const own = (item: any) => (item && typeof item.id === 'string' && item.id.trim() ? { id: item.id as string, createdAt: typeof item.createdAt === 'string' ? item.createdAt : now, updatedAt: now } : null);
    const quotations = !quoter ? [] : raw.quotations.flatMap((item): QuotationRecord[] => {
      const base = own(item), content = validateQuotationContent(item);
      if (!base || !content.ok) return [];
      const quotation: QuotationRecord = { ...content.value, ...base, number: null, version: 0, baseVersion: 0, createdById: quoter.id, createdBy: quoter.name };
      return [mapReferences(quotation, QUOTATION_REFERENCES, (entity, id) => (entity === 'project' ? importedAs.get(id) ?? id : id))];
    });
    const clients = !clientWriter ? [] : raw.clients.flatMap((item): ClientRecord[] => {
      const base = own(item), content = validateClientInput(item);
      return base && content.ok ? [{ ...content.value, ...base }] : [];
    });
    // Firmas, sello y plantillas de esas cotizaciones. Un archivo anterior no los trae: sus borradores entran sin firma.
    const shelf = <C extends object>(key: 'signatures' | 'templates', validate: (item: unknown) => LibraryValidation<C>) => ({
      items: !quoter ? [] : listed(jsonData, key).flatMap((item) => {
        const base = own(item), content = validate(item);
        return base && content.ok ? [{ ...content.value, ...base, version: 0, baseVersion: 0, createdById: quoter.id, createdBy: quoter.name }] : [];
      }),
      changes: {}, deletions: [], cursor: null,
    });
    const quotationLibrary = { signatures: shelf('signatures', validateQuotationSignature), templates: shelf('templates', validateQuotationTemplate) };
    const folders = !folderWriter ? [] : listed(jsonData, 'folders').flatMap((item) => fileFolder(item, now));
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
      patch: writer || quoter || clientWriter ? {
        quotations: workspace.quotations, quotationChanges: workspace.quotationChanges, clients: workspace.clients, clientChanges: workspace.clientChanges,
        folders: workspace.folders, folderChanges: workspace.folderChanges,
        quotationLibrary: workspace.quotationLibrary, // también la firma fijada en una cotización emitida
        localImport: { ...state.localImport, copies: joinCopies(state.localImport.copies, copies) },
      } : {},
      extras: !raw.quotations.length && !raw.clients.length ? null : {
        success: quotations.length + clients.length > 0,
        message: [
          extrasText(
            { added, skipped: quotations.length - added, unread: refused.quotations ? 0 : raw.quotations.length - quotations.length },
            { added: workspace.clients.length - state.clients.length, read: clients.length, unread: refused.clients ? 0 : raw.clients.length - clients.length },
          ),
          refused.quotations || refused.clients
            ? `${refused.quotations ? (refused.clients ? 'Las cotizaciones y los clientes' : 'Las cotizaciones') : 'Los clientes'} del archivo no se importaron: hace falta una cuenta que pueda editar ese módulo.`
            : '',
        ].filter(Boolean).join(' '),
      },
    };
  };

  return {
  pendingImportConflict: null,

  exportProjectAsJSON: (id?: string) => {
    const targetId = id || get().activeProjectId;
    const project = get().projects.find((p) => p.id === targetId) || get().getActiveProject();
    if (!project) return;
    const clientName = safeFileBase((project.client.name || '').slice(0, 80)) || 'Proyecto';
    exportFile(safeFileName(`SolarSim - ${clientName} - ${project.client.projectId || 'SP-2026'}`, 'json'), 'single_project', { project },
      `¡Proyecto "${project.client.name}" exportado como JSON!`);
  },

  exportAllProjectsAsJSON: () => {
    const { projects } = get();
    exportFile(`SolarSim_Pro_Backup_Proyectos_${new Date().toISOString().split('T')[0]}.json`, 'projects_backup', { totalProjects: projects.length, projects },
      `¡Respaldo de ${projects.length} proyectos exportado!`);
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
      syncNow();
    }
    return { success: projects.success || extras.success, message: [projects.success ? projects.message : '', extras.message].filter(Boolean).join(' '), count: projects.count };
  },

  resolveImportConflict: (strategy) => {
    const conflict = get().pendingImportConflict;
    if (!conflict) return;
    const { incomingProject, conflictingProject } = conflict;
    const currentProjects = get().projects, overwrite = strategy === 'overwrite';
    let imported: ProjectSimulation;
    let message: string;

    if (overwrite) {
      imported = {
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
      message = `¡Proyecto "${incomingProject.client.name}" sobrescrito con éxito!`;
    } else if (strategy === 'next_sequence') {
      const sequence = generateNextProjectSequence(currentProjects);
      imported = asNewProject(incomingProject, createProjectId('proj-imported'), { ...incomingProject.client, ...sequence });
      message = `¡Proyecto importado con nuevo ID asignado (${sequence.projectId})!`;
    } else {
      const { cleanName: name, projectId, quoteNumber } = generateDuplicateProjectIdentifiers(incomingProject, currentProjects);
      imported = asNewProject(incomingProject, createProjectId('proj-imported'), { ...incomingProject.client, name, projectId, quoteNumber });
      message = `¡Proyecto importado como versión (${projectId})!`;
    }

    const { projects: [target], patch, extras } = restoreFile(conflict.backup, [imported], new Map([[incomingProject.id, imported.id]]));
    // Al sobrescribir, la propuesta conserva su cliente y su carpeta si los del archivo no existen aquí.
    const entry = overwrite ? { ...target, clientId: target.clientId ?? conflictingProject.clientId, folderId: target.folderId ?? conflictingProject.folderId } : target;
    openImported(entry.id, extras ? `${message} ${extras.message}` : message, {
      ...patch,
      projects: overwrite ? currentProjects.map((p) => (p.id === entry.id ? entry : p)) : [entry, ...currentProjects],
      pendingImportConflict: null,
    }, overwrite);
  },

  cancelImportConflict: () => set({ pendingImportConflict: null }),
  };
};
