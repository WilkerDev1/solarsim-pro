/**
 * Primera configuración tras iniciar sesión (pura e inyectable). Los pasos críticos bloquean el desbloqueo de la app y
 * se ejecutan en orden; cada uno que termina queda anotado en el marcador persistido (`accessBootstrap`) junto con lo
 * que descargó, así que una interrupción reanuda desde el paso que faltaba. El marcador pasa a `done` solo si un
 * guardado en disco lo confirmó (cuota llena ⇒ la próxima vez se reanuda). Los diferidos corren después, en segundo
 * plano, con reintento. Ver docs/WEB_RUNTIME.md («Puerta de acceso»).
 */

/**
 * Todas las colecciones del espacio son críticas: con la sincronización automática apagada nadie más las descargaría, y
 * un diferido vive solo en memoria (tres intentos; se pierde si se cierra la app). Las carpetas van antes que las
 * propuestas (`hideFromGeneral`) y los clientes antes que lo que los enlaza. Son solo descargas: lo pendiente de este
 * equipo no sube aquí.
 */
export const CRITICAL_BOOTSTRAP_STEPS = ['account', 'policy', 'company', 'folders', 'clients', 'projects', 'quotations', 'quotationLibrary', 'catalog', 'tariffs'] as const;
export type CriticalBootstrapStep = (typeof CRITICAL_BOOTSTRAP_STEPS)[number];
/** Diferidos: lo que no es trabajo del espacio y se puede usar la app sin ello (los precios vuelven con cualquier sincronización; la clave, al abrir la app). */
export const DEFERRED_BOOTSTRAP_STEPS = ['priceObservations', 'aiKey'] as const;
export type DeferredBootstrapStep = (typeof DEFERRED_BOOTSTRAP_STEPS)[number];

export const BOOTSTRAP_STEP_LABELS: Record<CriticalBootstrapStep | DeferredBootstrapStep, string> = {
  account: 'Cuenta', policy: 'Funciones de la organización', company: 'Empresa y marca', folders: 'Carpetas', clients: 'Clientes',
  projects: 'Propuestas', quotations: 'Cotizaciones', quotationLibrary: 'Plantillas, firmas y sellos', catalog: 'Catálogo de equipos',
  tariffs: 'Tarifas', priceObservations: 'Historial de precios', aiKey: 'Clave de IA de la organización',
};

/**
 * Marcador persistido en `solarsim-pro-storage`. `scope` es el espacio (servidor|organización) al que pertenece: solo
 * cuenta para la puerta si coincide con el espacio activo (`isBootstrapDoneFor`). `doneScopes` recuerda los demás
 * espacios ya configurados en este equipo: volver a uno (otra organización, otra cuenta) no repite la descarga.
 */
export interface AccessBootstrap {
  scope: string;
  status: 'pending' | 'done';
  completedAt: string | null;
  /** Pasos críticos ya descargados y guardados con este marcador (se reanuda desde el primero que falte). */
  completedSteps: CriticalBootstrapStep[];
  /** Otros espacios cuya primera configuración ya terminó (sus datos siguen en el equipo, archivados). */
  doneScopes?: string[];
}

/** El arranque vale solo para su espacio: completo y con el mismo `scope` que el espacio activo. */
export function isBootstrapDoneFor(bootstrap: Pick<AccessBootstrap, 'status' | 'scope'> | null | undefined, scope: string): boolean {
  return bootstrap?.status === 'done' && bootstrap.scope === scope;
}

/** Detalle de un paso omitido por permisos. */
export const SKIPPED_STEP_DETAIL = 'Sin acceso';
export const OFFLINE_FIRST_RUN_TEXT = 'Sin conexión: la primera configuración necesita internet.';
export const STORAGE_FULL_TEXT = 'No se pudo guardar en este equipo: el espacio reservado está lleno. Libera espacio y reintenta.';
/** Otra pestaña tomó el cerrojo de escritura: esta deja de descargar y de guardar (no es falta de espacio). */
export const LOCK_LOST_TEXT = 'SolarSim se abrió en otra pestaña y esa tiene el control. Esta dejó de descargar para no pisar sus datos.';

export type BootstrapFailureReason = 'offline' | 'client_outdated' | 'storage_full' | 'lock_lost' | 'error';

/** Resultado de un paso: `ok` o el motivo ya redactado (los fallos de red vienen de `networkErrorMessage`). */
export type BootstrapStepResult = { ok: true; detail?: string } | { ok: false; error: string; reason?: BootstrapFailureReason };

export interface BootstrapStepContext {
  /** Avance de un paso largo, p. ej. «Propuestas 41 de 68». */
  progress(done: number, total: number): void;
  /** Bytes recibidos de la respuesta (con `total` si llegó `Content-Length`), antes de poder contar propuestas. */
  bytes(received: number, total: number | null): void;
  /** `false` si esta pestaña perdió el cerrojo de escritura: el paso no debe escribir nada más. */
  canWrite(): boolean;
}

export type BootstrapEvent =
  | { type: 'step'; step: CriticalBootstrapStep; status: 'running' }
  | { type: 'step'; step: CriticalBootstrapStep; status: 'done'; detail?: string }
  | { type: 'progress'; step: CriticalBootstrapStep; done: number; total: number }
  | { type: 'bytes'; step: CriticalBootstrapStep; received: number; total: number | null }
  | { type: 'failed'; step: CriticalBootstrapStep | 'save'; reason: BootstrapFailureReason; message: string };

export type BootstrapOutcome =
  | { status: 'done' }
  /** La sesión cambió (cerró sesión, otra cuenta u organización): lo que llegue tarde se descarta. */
  | { status: 'stale' }
  | { status: 'failed'; step: CriticalBootstrapStep | 'save'; reason: BootstrapFailureReason; message: string };

export interface BootstrapDeps {
  steps: Record<CriticalBootstrapStep, (context: BootstrapStepContext) => Promise<BootstrapStepResult>>;
  /** Pasos ya completados por un intento anterior (persistidos). */
  completed: readonly CriticalBootstrapStep[];
  isOnline(): boolean;
  /** Texto «Actualiza SolarSim…» si la API rechazó esta versión (426), o `null`. */
  outdatedMessage(): string | null;
  /** Época de sesión: `false` si la sesión que empezó el arranque ya no es la actual. */
  isCurrent(): boolean;
  /**
   * Cerrojo de escritura (web): `false` si otra pestaña tomó el control. Se comprueba antes y después de cada paso y antes
   * de guardar; al perderlo el arranque se detiene con `lock_lost`. Sin la función, siempre se puede escribir.
   */
  canWrite?(): boolean;
  /**
   * Paso de un módulo que la cuenta no puede ver (ADR 0016, `bootstrapStepSkipped`): no se pide y se da por hecho, para
   * que la puerta abra. Si el acceso vuelve, lo descarga la sincronización normal (los cursores se reinician).
   */
  skipped?(step: CriticalBootstrapStep): boolean;
  /** Anota el paso como completado en el marcador (en memoria; viaja al disco con lo descargado). */
  markStep(step: CriticalBootstrapStep): void;
  /** Escribe ya lo pendiente en disco; `false` si no se pudo (cuota llena, pestaña sin cerrojo). */
  persist(): boolean;
  /** Marca `done`, lo guarda y devuelve si el guardado salió; si no, deja el marcador como estaba. */
  complete(): boolean;
  onEvent?(event: BootstrapEvent): void;
}

const messageOf = (error: unknown) => (error instanceof Error && error.message ? error.message : 'No se pudo completar el paso.');

/** Ejecuta los pasos críticos que falten, en orden, y se detiene en el primero que falla. */
export async function runAccessBootstrap(deps: BootstrapDeps): Promise<BootstrapOutcome> {
  const emit = (event: BootstrapEvent) => deps.onEvent?.(event);
  const fail = (step: CriticalBootstrapStep | 'save', reason: BootstrapFailureReason, message: string): BootstrapOutcome => {
    emit({ type: 'failed', step, reason, message });
    return { status: 'failed', step, reason, message };
  };
  const canWrite = () => deps.canWrite?.() ?? true;
  const done = new Set(deps.completed);
  for (const step of CRITICAL_BOOTSTRAP_STEPS) {
    if (done.has(step)) {
      emit({ type: 'step', step, status: 'done' });
      continue;
    }
    if (!deps.isCurrent()) return { status: 'stale' };
    if (!canWrite()) return fail(step, 'lock_lost', LOCK_LOST_TEXT);
    if (deps.skipped?.(step)) {
      deps.markStep(step);
      emit({ type: 'step', step, status: 'done', detail: SKIPPED_STEP_DETAIL });
      continue;
    }
    const outdated = deps.outdatedMessage();
    if (outdated) return fail(step, 'client_outdated', outdated);
    if (!deps.isOnline()) return fail(step, 'offline', OFFLINE_FIRST_RUN_TEXT);
    emit({ type: 'step', step, status: 'running' });
    let result: BootstrapStepResult;
    try {
      result = await deps.steps[step]({
        progress: (count, total) => { if (deps.isCurrent()) emit({ type: 'progress', step, done: count, total }); },
        bytes: (received, total) => { if (deps.isCurrent()) emit({ type: 'bytes', step, received, total }); },
        canWrite,
      });
    } catch (error) {
      result = { ok: false, error: messageOf(error) };
    }
    // Una respuesta tardía de una sesión anterior nunca se anota ni se muestra.
    if (!deps.isCurrent()) return { status: 'stale' };
    // Perdido el cerrojo durante el paso: lo que trajo no se anota y nada posterior corre.
    if (!canWrite()) return fail(step, 'lock_lost', LOCK_LOST_TEXT);
    if (!result.ok) {
      const outdatedNow = deps.outdatedMessage();
      if (outdatedNow || result.reason === 'client_outdated') return fail(step, 'client_outdated', outdatedNow ?? result.error);
      if (!deps.isOnline() || result.reason === 'offline') return fail(step, 'offline', OFFLINE_FIRST_RUN_TEXT);
      return fail(step, result.reason ?? 'error', result.error);
    }
    deps.markStep(step);
    emit({ type: 'step', step, status: 'done', ...(result.detail ? { detail: result.detail } : {}) });
  }
  if (!deps.isCurrent()) return { status: 'stale' };
  if (!canWrite()) return fail('save', 'lock_lost', LOCK_LOST_TEXT);
  // Lo descargado se guarda antes de dar el arranque por terminado: sin disco, la próxima vez se reanuda. Un guardado que
  // rechaza el cerrojo (otra pestaña) no es falta de espacio.
  if (!deps.persist() || !deps.complete()) return canWrite() ? fail('save', 'storage_full', STORAGE_FULL_TEXT) : fail('save', 'lock_lost', LOCK_LOST_TEXT);
  return { status: 'done' };
}

export interface DeferredDeps {
  steps: Record<DeferredBootstrapStep, () => Promise<{ ok: boolean; error?: string }>>;
  /** Sesión vigente y, en web, con el cerrojo de escritura: si no, se detiene como `stale`. */
  isCurrent(): boolean;
  /** Espera entre reintentos (inyectable en pruebas). */
  wait(ms: number): Promise<void>;
  /** Intentos por paso (por defecto 3) y esperas entre ellos. */
  attempts?: number;
  backoffMs?: readonly number[];
  onResult?(step: DeferredBootstrapStep, result: { ok: boolean; error?: string; attempts: number }): void;
}

/**
 * Diferidos: en segundo plano, después del desbloqueo. Cada uno es independiente (su fallo no bloquea a los demás) y se
 * reintenta con espera creciente; lo que siga fallando lo recoge la sincronización periódica de la app.
 */
export async function runDeferredBootstrap(deps: DeferredDeps): Promise<Record<DeferredBootstrapStep, boolean> | 'stale'> {
  const attempts = deps.attempts ?? 3;
  const backoff = deps.backoffMs ?? [5_000, 20_000];
  const outcome = {} as Record<DeferredBootstrapStep, boolean>;
  for (const step of DEFERRED_BOOTSTRAP_STEPS) {
    let last: { ok: boolean; error?: string } = { ok: false };
    let tries = 0;
    while (tries < attempts) {
      if (!deps.isCurrent()) return 'stale';
      tries++;
      try { last = await deps.steps[step](); } catch (error) { last = { ok: false, error: messageOf(error) }; }
      if (!deps.isCurrent()) return 'stale';
      if (last.ok) break;
      if (tries < attempts) await deps.wait(backoff[Math.min(tries - 1, backoff.length - 1)] ?? 0);
    }
    outcome[step] = last.ok;
    deps.onResult?.(step, { ...last, attempts: tries });
  }
  return outcome;
}

/** Espacios configurados en este equipo: los recordados más el del marcador si está completo. */
export function configuredScopes(bootstrap: AccessBootstrap | null | undefined): string[] {
  const scopes = new Set(bootstrap?.doneScopes ?? []);
  if (bootstrap?.status === 'done') scopes.add(bootstrap.scope);
  return [...scopes];
}

/**
 * Marcador al hidratar. Sin el campo (datos de la 2.17.1 o anteriores) y con usuario recordado: arranque completo para
 * SU espacio y para los archivados que completaron su descarga (`downloadedScopes`, de `downloadedArchiveScopes`); uno
 * parcial cotizaría con tarifas y catálogo de fábrica, así que lo configura la puerta al entrar en él. Un marcador de otro
 * espacio con usuario recordado no vale para este: se reinicia como pendiente del espacio activo, recordando el suyo si
 * estaba completo. Sin usuario se conserva tal cual (al volver a entrar en ese espacio no se repite la descarga).
 */
export function migrateAccessBootstrap(stored: unknown, hasUser: boolean, scope: string, downloadedScopes: readonly string[] = []): AccessBootstrap | null {
  if (stored && typeof stored === 'object') {
    const value = stored as Partial<AccessBootstrap>;
    if ((value.status === 'pending' || value.status === 'done') && typeof value.scope === 'string') {
      const completedSteps = Array.isArray(value.completedSteps) ? CRITICAL_BOOTSTRAP_STEPS.filter((step) => value.completedSteps!.includes(step)) : [];
      const doneScopes = Array.isArray(value.doneScopes) ? [...new Set(value.doneScopes.filter((item): item is string => typeof item === 'string' && item !== 'local'))] : [];
      const marker: AccessBootstrap = { scope: value.scope, status: value.status, completedAt: typeof value.completedAt === 'string' ? value.completedAt : null, completedSteps, ...(doneScopes.length ? { doneScopes } : {}) };
      return hasUser && value.scope !== scope ? bootstrapForSignIn(marker, scope) : marker;
    }
  }
  // Quien ya tenía sesión en la 2.17.1 no ve la puerta ni vuelve a iniciar sesión.
  if (!hasUser) return null;
  const doneScopes = [...new Set(downloadedScopes.filter((item) => item !== 'local' && item !== scope))];
  return { scope, status: 'done', completedAt: null, completedSteps: [...CRITICAL_BOOTSTRAP_STEPS], ...(doneScopes.length ? { doneScopes } : {}) };
}

/**
 * Marcador al iniciar sesión o al cambiar de espacio (organización o servidor): el mismo espacio conserva su marcador (uno
 * a medias se reanuda); un espacio ya configurado en este equipo vuelve completo, sin repetir la descarga; otro espacio
 * empieza pendiente. Los espacios configurados viajan siempre con el marcador.
 */
export function bootstrapForSignIn(previous: AccessBootstrap | null, scope: string): AccessBootstrap {
  if (previous?.scope === scope) return previous;
  const doneScopes = configuredScopes(previous);
  const remembered = doneScopes.length ? { doneScopes } : {};
  if (doneScopes.includes(scope)) return { scope, status: 'done', completedAt: null, completedSteps: [...CRITICAL_BOOTSTRAP_STEPS], ...remembered };
  return { scope, status: 'pending', completedAt: null, completedSteps: [], ...remembered };
}
