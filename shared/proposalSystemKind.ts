import { resolveGridConnection, type GridConnectionFields } from './gridConnection.js';
import { equipmentTotals, readEquipment, type LegacySystemSpecs } from './equipment/index.js';

/**
 * Tipo comercial de una propuesta, el que lleva el nombre de su PDF:
 *
 * - `off_grid`: sistema aislado (sin red), con o sin baterías.
 * - `hybrid`: conectado a la red (con exportación o inyección cero) con baterías en uso.
 * - `injection`: conectado a la red sin baterías (con exportación o inyección cero).
 *
 * Sale de la misma lectura que el tipo de instalación del resumen ejecutivo (`installationTypeLabel`): la conexión
 * con `resolveGridConnection` y las baterías con capacidad con `hasBatteryStorage`.
 */
export type ProposalSystemKind = 'injection' | 'hybrid' | 'off_grid';

/** Hay baterías en uso con capacidad (> 0 kWh). `readEquipment` ya devuelve `[]` con `hasBattery` apagado. */
export const hasBatteryStorage = (specs: LegacySystemSpecs): boolean => equipmentTotals(readEquipment(specs)).batteryNominalKWh > 0;

export function proposalSystemKind(project: { rates?: GridConnectionFields | null; specs: LegacySystemSpecs }): ProposalSystemKind {
  if (resolveGridConnection(project.rates) === 'off_grid') return 'off_grid';
  return hasBatteryStorage(project.specs) ? 'hybrid' : 'injection';
}
