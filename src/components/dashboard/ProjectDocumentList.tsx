import { supplySummaryText } from '../../../shared/offGridSupply';
import { ProposalGroupControls, useProposalLinkDrop, proposalDropMessage } from "../../features/proposals/ProposalGroupControls";
import { proposalFamily, startProposalDrag, stopProposalDrag } from "../../features/proposals/proposalGroups";
import { ProposalDecisionField } from "../../features/proposals/ProposalDecisionField";
import React, { useMemo } from "react";
import { Cloud, FileText, Laptop } from "lucide-react";
import { ProjectSimulation } from "../../types";
import { useSimulationStore } from "../../store/useSimulationStore";
import { useShallow } from 'zustand/react/shallow';
import { calculateTotalDCCapacityKWp } from "../../utils/equipmentSpecsUtils";
import { ProjectActionsMenu } from "./ProjectActionsMenu";
import { projectType, projectSyncLabel } from "./projectPresentation";
import { ProposalDates } from "./ProposalDates";
import { LegacyRegimeBadge } from "../../features/proposals/LegacyRegimeBadge";
import { ProposalLockBadge } from "../../features/proposals/ProposalLockBadge";
import { proposalLockOf } from "../../features/proposals/proposalLock";
import { contractPriceForTotals, incompleteReasonsText, proposalCompleteness } from "../../domain/proposalCompleteness";
import { ProposalClientBadge } from "../clients/ProposalClientLink";
import { InfoTip } from "../simulator/params/ui/InfoTip";
import { useEnergyCalculationMode } from "../../features/application/useApplicationFeatures";
import { summaryMoney } from "../hub/proposalSummaryData";

export function ProjectDocumentList({ projects, stacked = false }: {
  projects: ProjectSimulation[];
  /** Shell móvil: filas apiladas legibles (nombre, kWp/precio, estado) en lugar de la tabla ancha. */
  stacked?: boolean;
}) {
  if (stacked)
    return (
      <ul aria-label="Propuestas" className="mobile-proposal-list divide-y divide-slate-100 overflow-hidden rounded-xl border border-slate-200 bg-white dark:divide-zinc-800 dark:border-zinc-800 dark:bg-zinc-900">
        {projects.map((project) => <ProjectDocumentStackedRow key={project.id} project={project} />)}
      </ul>
    );
  return (
    <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
      <table className="w-full min-w-[760px] xl:min-w-[1120px] border-collapse text-left text-sm">
        <caption className="sr-only">
          Propuestas. Abrir un documento con su nombre; arrastrarlo para moverlo
          a una carpeta, mantenerlo sobre otra para enlazarlo o soltarlo enseguida
          fuera de su grupo para desenlazarlo.
        </caption>
        <thead className="bg-slate-50 text-xs font-medium text-slate-600 dark:bg-zinc-800/60 dark:text-zinc-300">
          <tr>
            <th scope="col" className="px-5 py-3">Documento</th>
            <th scope="col" className="px-4 py-3 text-right">Potencia DC</th>
            <th scope="col" className="hidden px-4 py-3 xl:table-cell">Distribuidora / tipo</th>
            <th scope="col" className="hidden px-4 py-3 xl:table-cell">Actualización</th>
            <th scope="col" className="px-4 py-3">Sincronización</th>
            <th scope="col" className="px-4 py-3">Estado de propuesta</th>
            <th scope="col" className="px-3 py-3"><span className="sr-only">Acciones</span></th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100 dark:divide-zinc-800">{projects.map((project) => <ProjectDocumentRow key={project.id} project={project} />)}</tbody>
      </table>
    </div>
  );
}

/**
 * Lo que antes solo enseñaban las tarjetas: el cliente enlazado del directorio (distinto del nombre impreso), si la
 * propuesta no tiene los mínimos para calcular (ADR 0009), «Incompleta» con el motivo en un ⓘ discreto, y el candado de
 * una bloqueada por un ADMIN (ADR 0016) con quién y cuándo en su ⓘ.
 */
function ProposalListMarks({ project }: { project: ProjectSimulation }) {
  const completeness = useMemo(() => proposalCompleteness(project), [project]);
  if (!project.clientId && !completeness.incomplete && !proposalLockOf(project)) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-3">
      <ProposalLockBadge project={project} className="mt-2" />
      <ProposalClientBadge project={project} />
      {completeness.incomplete && (
        <p data-proposal-incomplete className="mt-2 flex items-center gap-1 text-xs font-semibold text-slate-600 dark:text-zinc-300">
          Incompleta
          <InfoTip label="Qué falta" text={incompleteReasonsText(completeness)} />
        </p>
      )}
    </div>
  );
}

function ProjectDocumentRow({ project }: { project: ProjectSimulation }) {
  const { projects, setActiveProject } = useSimulationStore(useShallow((s) => ({ projects: s.projects, setActiveProject: s.setActiveProject })));
  const family = proposalFamily(project, projects), drop = useProposalLinkDrop(project);
  return (
    <tr key={project.id} data-proposal-drop-target draggable onDragStart={(event) => startProposalDrag(event, project.id, project.client.name || "Sin nombre")} onDragEnd={stopProposalDrag}
      {...drop.events} className={`group hover:bg-slate-50 dark:hover:bg-zinc-800/40 ${drop.hover === "ready" ? "proposal-drop-ready" : ""}`}>
      <td className="w-[42%] px-5 py-3.5">
        <div className={`flex items-center gap-3 ${family.grouped ? "proposal-family-mark" : ""}`} style={{ marginInlineStart: family.depth * 20, ...({ "--family-color": family.color } as React.CSSProperties), }}>
          <FileText className="h-5 w-5 shrink-0 text-slate-400 dark:text-zinc-500" aria-hidden="true" />
          <div className="min-w-0">
            <ProposalGroupControls project={project} />
            {drop.hover && <span className="proposal-drop-message">{proposalDropMessage(drop.hover)}</span>}
            {drop.feedback && <span role="status" className="proposal-drop-message">{drop.feedback}</span>}
            <button type="button" onClick={() => setActiveProject(project.id, "project-hub")}
              className="block text-left font-semibold text-slate-900 hover:text-emerald-700 dark:text-zinc-100 dark:hover:text-emerald-300">{project.client.name || "Sin nombre"}</button>
            <p className="mt-1 text-xs text-slate-500 dark:text-zinc-400">{project.client.projectId || "Sin código"} ·{" "}{project.client.province || "Sin provincia"}</p>
            <ProposalListMarks project={project} />
            <LegacyRegimeBadge project={project} className="mt-1" />
            <p className="mt-1 text-xs text-slate-500 dark:text-zinc-400 xl:hidden">
              {supplySummaryText(project.rates, project.rates.distributor)} · {projectType(project)} ·{" "}
              <ProposalDates project={project} labels="short" />
            </p>
          </div>
        </div>
      </td>
      <td className="whitespace-nowrap px-4 py-3.5 text-right font-medium tabular-nums text-slate-800 dark:text-zinc-200">
        {calculateTotalDCCapacityKWp(project.specs).toFixed(2)}{" "}
        <span className="text-xs font-normal text-slate-500 dark:text-zinc-400">kWp</span>
      </td>
      <td className="hidden px-4 py-3.5 xl:table-cell text-slate-700 dark:text-zinc-200">
        {supplySummaryText(project.rates, project.rates.distributor)}
        <p className="mt-1 text-xs text-slate-500 dark:text-zinc-400">{projectType(project)}</p>
      </td>
      <td className="hidden whitespace-nowrap px-4 py-3.5 xl:table-cell text-xs text-slate-600 dark:text-zinc-300">
        <ProposalDates project={project} layout="stacked" labels="short" />
        <p className="mt-1 max-w-40 truncate text-slate-500 dark:text-zinc-400" title={project.authorName}>{project.authorName || "Sin autor"}</p>
      </td>
      <td className="px-4 py-3.5">
        <span className={`flex items-center gap-1.5 text-xs ${project.syncStatus === "conflict" ? "text-amber-700 dark:text-amber-400" : "text-slate-600 dark:text-zinc-300"}`}>
          {project.syncStatus === "synced" ? <Cloud className="h-3.5 w-3.5 shrink-0" /> : <Laptop className="h-3.5 w-3.5 shrink-0" />}
          {projectSyncLabel(project)}
        </span>
      </td>
      <td className="min-w-[244px] px-4 py-3.5"><ProposalDecisionField project={project} /></td>
      <td className="px-3 py-3.5"><ProjectActionsMenu project={project} /></td>
    </tr>
  );
}

function ProjectDocumentStackedRow({ project }: { project: ProjectSimulation }) {
  const { projects, setActiveProject } = useSimulationStore(useShallow((s) => ({ projects: s.projects, setActiveProject: s.setActiveProject })));
  const mode = useEnergyCalculationMode();
  const family = proposalFamily(project, projects);
  const price = useMemo(() => contractPriceForTotals(project, mode), [project, mode]);
  return (
    <li data-proposal-row className="px-4 py-3">
      <div className={`flex items-start gap-2 ${family.grouped ? "proposal-family-mark" : ""}`}
        style={{ marginInlineStart: Math.min(family.depth, 2) * 12, ...({ "--family-color": family.color } as React.CSSProperties), }}>
        <div className="min-w-0 flex-1">
          <ProposalGroupControls project={project} />
          <button type="button" onClick={() => setActiveProject(project.id, "project-hub")} className="block min-h-11 w-full text-left text-base font-semibold leading-snug text-slate-900 dark:text-zinc-100">{project.client.name || "Sin nombre"}</button>
          <p className="text-xs text-slate-500 dark:text-zinc-400">{project.client.projectId || "Sin código"} · {project.client.province || "Sin provincia"}</p>
          <p className="mt-1 text-sm font-medium tabular-nums text-slate-800 dark:text-zinc-200">
            {calculateTotalDCCapacityKWp(project.specs).toFixed(2)} <span className="text-xs font-normal text-slate-500 dark:text-zinc-400">kWp</span>
            <span className="mx-1.5 text-slate-300 dark:text-zinc-600" aria-hidden>·</span>
            {price > 0 ? <>{summaryMoney(price)} <span className="text-xs font-normal text-slate-500 dark:text-zinc-400">USD</span></> : "—"}
          </p>
          <ProposalListMarks project={project} />
          <LegacyRegimeBadge project={project} className="mt-1" />
        </div>
        <ProjectActionsMenu project={project} />
      </div>
      <div className="mt-2"><ProposalDecisionField project={project} /></div>
    </li>
  );
}
