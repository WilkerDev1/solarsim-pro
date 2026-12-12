/**
 * Seguimiento comercial de una propuesta importada (puro). Sin cuenta, el responsable y quien registró eran solo un nombre; la
 * API guarda cuentas y descarta los nombres sueltos, y un reporte ya guardado no puede cambiar. Por eso los nombres pasan al
 * texto de la nota ANTES de subir: lo que se envía, lo que el servidor guarda y lo que se ve es lo mismo, y siempre igual.
 */
import type { ProjectSimulation } from '../../types';
import { isProposalCommercialReport, type ProposalCommercial, type ProposalCommercialReport } from '../../../shared/proposalCommercial';

const NOTE_MAX = 4000;
const REPORTS_MAX = 500;
const named = (name: string | undefined) => name?.trim() || '';

export function importedCommercial(project: Pick<ProjectSimulation, 'id' | 'commercial' | 'updatedAt'>, user: { id: string; name: string }): ProposalCommercial | undefined {
  const { commercial, id: projectId } = project;
  if (!commercial) return undefined;
  const source = [...(commercial.reports ?? [])];
  // La nota de antes del historial pasa a ser su primer reporte, como al registrar el primero en la app.
  if (!source.length && commercial.note?.trim()) source.push({
    id: `legacy-${projectId}`, projectId, status: commercial.status, note: commercial.note, ownerName: commercial.ownerName,
    createdAt: commercial.updatedAt || project.updatedAt, createdByName: commercial.updatedByName,
  });
  const owner = named(commercial.ownerName);
  if (owner && !source.some((report) => named(report.ownerName) === owner)) source.push({
    id: `responsable-${projectId}`, projectId, status: commercial.status, note: 'Antes de importar a Electsun.', ownerName: owner,
    createdAt: commercial.updatedAt || project.updatedAt,
  });
  const reports: ProposalCommercialReport[] = [], apart: ProposalCommercialReport[] = [];
  for (const { ownerId: _owner, ownerName, createdByName, ...report } of source) {
    const names = [named(ownerName) && `Responsable: ${named(ownerName)}`, named(createdByName) && `Registrado por: ${named(createdByName)}`].filter(Boolean).join(' · ');
    const base = { ...report, projectId, createdById: user.id, createdByName: user.name };
    const note = names ? `${report.note}\n\n${names}` : report.note;
    if (note.length <= NOTE_MAX) { reports.push({ ...base, note }); continue; }
    // Una nota llena no se recorta: los nombres van en un reporte propio.
    reports.push(base);
    apart.push({ ...base, id: `${report.id.slice(0, 140)}-nombres`, note: names });
  }
  return {
    ...commercial, ownerId: user.id, ownerName: user.name, updatedById: undefined,
    // Un reporte que la API no admite bloquearía la propuesta entera; el original sigue en la copia archivada.
    ...(commercial.reports || reports.length ? { reports: [...reports, ...apart].filter(isProposalCommercialReport).slice(0, REPORTS_MAX) } : {}),
  };
}
