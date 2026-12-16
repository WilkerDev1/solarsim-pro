/**
 * Qué colecciones sincroniza una cuenta según sus permisos por módulo (puro; ADR 0016). La API responde 403
 * `module_forbidden` a un módulo sin acceso: el cliente ni lo pide (descarga solo con «Ver», envía solo con «Editar») y
 * el primer acceso da esos pasos por hechos. `null` (modo local) lo puede todo.
 */
import { can, type PermissionModule, type PermissionSubject } from '../../../shared/permissions';
import type { CriticalBootstrapStep } from '../../features/session/accessBootstrap';

/**
 * Cada paso, con los módulos que lo abren (basta uno). Las carpetas agrupan propuestas y cotizaciones; el historial de
 * precios es del catálogo (el servidor acepta también los registros que nacen de una propuesta con Propuestas=Editar).
 */
export const SYNC_STEP_MODULES = Object.freeze({
  folders: ['proposals', 'quotations'],
  clients: ['clients'],
  projects: ['proposals'],
  quotations: ['quotations'],
  quotationLibrary: ['quotations'],
  catalog: ['catalog'],
  priceObservations: ['catalog'],
  tariffs: ['tariffs'],
} as const satisfies Record<string, readonly PermissionModule[]>);
export type ModuleSyncStep = keyof typeof SYNC_STEP_MODULES;

/** ¿Se descarga? Basta «Ver» en uno de sus módulos. */
export const syncStepVisible = (subject: PermissionSubject | null | undefined, step: ModuleSyncStep): boolean =>
  SYNC_STEP_MODULES[step].some((module) => can(subject, module, 'view'));

/** ¿Se envía lo pendiente? Hace falta «Editar» en uno de sus módulos; con solo «Ver» queda pendiente, sin salir. */
export const syncStepWritable = (subject: PermissionSubject | null | undefined, step: ModuleSyncStep): boolean =>
  SYNC_STEP_MODULES[step].some((module) => can(subject, module, 'edit'));

/** Historial de precios: también lo envía quien edita propuestas (los registros que nacen de una). */
export const priceObservationsWritable = (subject: PermissionSubject | null | undefined): boolean =>
  syncStepWritable(subject, 'priceObservations') || can(subject, 'proposals', 'edit');

/** Pasos del primer acceso que dependen de un módulo; cuenta, funciones y empresa siempre se descargan. */
const BOOTSTRAP_STEP_SYNC: Partial<Record<CriticalBootstrapStep, ModuleSyncStep>> = {
  folders: 'folders', clients: 'clients', projects: 'projects', quotations: 'quotations', quotationLibrary: 'quotationLibrary', catalog: 'catalog', tariffs: 'tariffs',
};

/** El primer acceso salta (y da por hecho) el paso de un módulo que la cuenta no puede ver. */
export function bootstrapStepSkipped(subject: PermissionSubject | null | undefined, step: CriticalBootstrapStep): boolean {
  const sync = BOOTSTRAP_STEP_SYNC[step];
  return !!sync && !syncStepVisible(subject, sync);
}

/** Resultado de un paso omitido: no es un error ni deja nada pendiente. */
export const SKIPPED_SYNC = Object.freeze({ success: true, message: 'Sin acceso a este módulo.' });
