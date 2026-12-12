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

let closingForUpdate = false;

/**
 * El cierre que viene es el de una actualización ya instalada o con el instalador en marcha: no se puede cancelar y la
 * interfaz ya preguntó antes de instalar (`leaveToInstall`). Solo se llama cuando la app se va a cerrar seguro.
 */
export function closeForUpdateWithoutAsking(): void { closingForUpdate = true; }

/** `ask` devuelve el índice del botón. En `will-prevent-unload`, `preventDefault()` es lo que permite salir. */
export function keepWindowOpenWithUnsavedChanges(contents: UnloadSource, ask: (options: typeof UNLOAD_PROMPT) => number): void {
  contents.on('will-prevent-unload', (event) => { if (closingForUpdate || ask(UNLOAD_PROMPT) === 1) event.preventDefault(); });
}
