import { ProjectSimulation } from './index';

export interface DiffFieldChange {
  field: string;
  section: string;
  oldValue: any;
  newValue: any;
  formattedOld: string;
  formattedNew: string;
}

export interface ProjectConflictInfo {
  scope?: string;
  reason?: string;
  projectId: string;
  localVersion: number;
  serverVersion: number;
  localProject: ProjectSimulation;
  serverProject: ProjectSimulation;
  lastModifiedByName: string;
  lastModifiedAt: string;
  diffs: DiffFieldChange[];
}
