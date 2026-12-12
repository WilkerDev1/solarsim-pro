/** Por qué se cortó un turno que nadie paró con Stop, según el motivo del corte (`AbortSignal.reason`). */
export const STOP_NOTICES: Partial<Record<string, string>> = {
  disabled: 'Detenido: el asistente se desactivó en Ajustes.',
  held: 'Detenido: cambia tu contraseña temporal para seguir.',
};
