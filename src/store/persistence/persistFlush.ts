/**
 * Guardado confirmado en disco, sin que las porciones del store importen el store (dependencia circular). El store
 * registra aquí su `flush` (src/store/useSimulationStore.ts); la primera configuración lo usa para no marcar el arranque
 * como completo si el guardado falló (cuota llena ⇒ la próxima vez se reanuda). Las pruebas lo sustituyen.
 */
let flush: (() => boolean) | null = null;

export function registerPersistFlush(next: (() => boolean) | null): void {
  flush = next;
}

/** Escribe ya lo pendiente; `false` si algo no se pudo guardar (cuota llena o pestaña sin cerrojo de escritura). */
export function flushPersistedState(): boolean {
  return flush ? flush() : true;
}
