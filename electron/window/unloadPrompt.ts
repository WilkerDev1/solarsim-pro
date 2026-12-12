/**
 * Cerrar o recargar la ventana con cambios sin guardar. Electron no muestra el aviso de `beforeunload` del navegador:
 * cancela el cierre en silencio. Aquí se pregunta con un diálogo nativo. Sin dependencias de Electron para poder probarlo.
 */
export const UNLOAD_PROMPT = {
  type: 'question' as const,
  title: 'Cambios sin guardar',
  message: 'Hay cambios sin guardar.',
  detail: 'Si sales ahora, se pierden.',
  buttons: ['Cancelar', 'Salir sin guardar'],
  defaultId: 0,
  cancelId: 0,
  noLink: true,
};

interface UnloadSource {
  on(event: 'will-prevent-unload', listener: (event: { preventDefault(): void }) => void): unknown;
}

/** `ask` devuelve el índice del botón. En `will-prevent-unload`, `preventDefault()` es lo que permite salir. */
export function keepWindowOpenWithUnsavedChanges(contents: UnloadSource, ask: (options: typeof UNLOAD_PROMPT) => number): void {
  contents.on('will-prevent-unload', (event) => { if (ask(UNLOAD_PROMPT) === 1) event.preventDefault(); });
}
