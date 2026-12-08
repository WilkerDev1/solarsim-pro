import { safeFileBase, safeFileName } from '../../../shared/fileName';
import { resolveBatteryDodPct, resolveBatteryEfficiencyPct } from '../../../shared/projectDefaults';
import { assumptionFields } from '../../../shared/assumptions';
import { createProjectId } from '../../utils/projectId';
import { commercialCopy } from '../../../shared/proposalCommercial';
import { projectMutationMetadata } from '../sync/projectMutation';
import { SimulationSlice, ImportExportSlice } from '../types';
import { LegacyProjectSpecs, ProjectSimulation } from '../../types';
import { BENCHMARK_LEGACY_SPECS, BENCHMARK_PROJECT } from '../../engine/referenceCase';
import { normalizeIncomingSpecs } from '../../domain/projectEdit';
import { generateNextProjectSequence, generateDuplicateProjectIdentifiers } from '../initialData';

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

const positive = (value: unknown): number | undefined => (typeof value === 'number' && value > 0 ? value : undefined);

export const createImportExportSlice: SimulationSlice<ImportExportSlice> = (set, get) => ({
  pendingImportConflict: null,

  exportProjectAsJSON: (id?: string) => {
    const targetId = id || get().activeProjectId;
    const project = get().projects.find((p) => p.id === targetId) || get().getActiveProject();
    if (!project) return;

    const exportPayload = {
      app: 'SolarSim Pro',
      version: '2.17.0',
      exportedAt: new Date().toISOString(),
      type: 'single_project',
      project,
    };

    const clientName = safeFileBase((project.client.name || '').slice(0, 80)) || 'Proyecto';
    const projId = project.client.projectId || 'SP-2026';
    const filename = safeFileName(`SolarSim - ${clientName} - ${projId}`, 'json');

    const jsonStr = JSON.stringify(exportPayload, null, 2);
    const blob = new Blob([jsonStr], { type: 'application/json;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);

    set({ saveFeedbackMessage: `¡Proyecto "${project.client.name}" exportado como JSON!` });
    setTimeout(() => set({ saveFeedbackMessage: null }), 3500);
  },

  exportAllProjectsAsJSON: () => {
    const { projects } = get();
    const exportPayload = {
      app: 'SolarSim Pro',
      version: '2.17.0',
      exportedAt: new Date().toISOString(),
      type: 'projects_backup',
      totalProjects: projects.length,
      projects,
    };

    const dateStr = new Date().toISOString().split('T')[0];
    const filename = `SolarSim_Pro_Backup_Proyectos_${dateStr}.json`;

    const jsonStr = JSON.stringify(exportPayload, null, 2);
    const blob = new Blob([jsonStr], { type: 'application/json;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);

    set({ saveFeedbackMessage: `¡Respaldo de ${projects.length} proyectos exportado!` });
    setTimeout(() => set({ saveFeedbackMessage: null }), 3500);
  },

  importProjectsFromJSON: (jsonData: any) => {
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
      const processedProjects: ProjectSimulation[] = [];

      for (const proj of importedList) {
        let finalId = proj.id;
        if (!finalId || existingIds.has(finalId)) {
          finalId = createProjectId("proj-imported");
        }
        existingIds.add(finalId);

        const currentUser = get().syncSettings?.currentUser;
        processedProjects.push({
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

      const newProjectsList = [...processedProjects, ...currentProjects];
      const firstImportedId = processedProjects[0].id;

      set({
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
      };
    } catch (err: any) {
      console.error('Error importing project JSON:', err);
      return {
        success: false,
        message: `Error al procesar el archivo: ${err?.message || 'Formato inválido'}`,
        count: 0,
      };
    }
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

    set({
      projects: updatedProjects,
      activeProjectId: targetActiveId,
      activeView: 'simulator',
      pendingImportConflict: null,
      saveFeedbackMessage: toastMsg,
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
});
