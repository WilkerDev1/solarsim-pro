/**
 * Primera configuración tras iniciar sesión (pura e inyectable). Los pasos críticos bloquean el desbloqueo de la app y
 * se ejecutan en orden; cada uno que termina queda anotado en el marcador persistido (`accessBootstrap`) junto con lo
 * que descargó, así que una interrupción reanuda desde el paso que faltaba. El marcador pasa a `done` solo si un
 * guardado en disco lo confirmó (cuota llena ⇒ la próxima vez se reanuda). Los diferidos corren después, en segundo
 * plano, con reintento. Ver docs/WEB_RUNTIME.md («Puerta de acceso»).
 */

export const CRITICAL_BOOTSTRAP_STEPS = ['account', 'policy', 'company', 'projects', 'catalog', 'tariffs'] as const;
export type CriticalBootstrapStep = (typeof CRITICAL_BOOTSTRAP_STEPS)[number];
export const DEFERRED_BOOTSTRAP_STEPS = ['clients', 'quotations', 'quotationLibrary', 'priceObservations', 'aiKey'] as const;
export type DeferredBootstrapStep = (typeof DEFERRED_BOOTSTRAP_STEPS)[number];

export const BOOTSTRAP_STEP_LABELS: Record<CriticalBootstrapStep | DeferredBootstrapStep, string> = {
  account: 'Cuenta',
  policy: 'Funciones de la organización',
  company: 'Empresa y marca',
  projects: 'Propuestas',
  catalog: 'Catálogo de equipos',
  tariffs: 'Tarifas',
  clients: 'Clientes',
  quotations: 'Cotizaciones',
  quotationLibrary: 'Plantillas y firmas de cotización',
  priceObservations: 'Historial de precios',
  aiKey: 'Clave de IA de la organización',
};

/** Marcador persistido en `solarsim-pro-storage`. `scope` es el espacio (servidor|organización) al que pertenece. */
export interface AccessBootstrap {
  scope: string;
  status: 'pending' | 'done';
  completedAt: string | null;
  /** Pasos críticos ya descargados y guardados con este marcador (se reanuda desde el primero que falte). */
  completedSteps: CriticalBootstrapStep[];
}

export const OFFLINE_FIRST_RUN_TEXT = 'Sin conexión: la primera configuración necesita internet.';
export const STORAGE_FULL_TEXT = 'No se pudo guardar en este equipo: el espacio reservado está lleno. Libera espacio y reintenta.';

export type BootstrapFailureReason = 'offline' | 'client_outdated' | 'storage_full' | 'error';

/** Resultado de un paso: `ok` o el motivo ya redactado (los fallos de red vienen de `networkErrorMessage`). */
export type BootstrapStepResult = { ok: true; detail?: string } | { ok: false; error: string; reason?: BootstrapFailureReason };

export interface BootstrapStepContext {
  /** Avance de un paso largo, p. ej. «Propuestas 41 de 68». */
  progress(done: number, total: number): void;
}

export type BootstrapEvent =
  | { type: 'step'; step: CriticalBootstrapStep; status: 'running' }
  | { type: 'step'; step: CriticalBootstrapStep; status: 'done'; detail?: string }
  | { type: 'progress'; step: CriticalBootstrapStep; done: number; total: number }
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
  const done = new Set(deps.completed);
  for (const step of CRITICAL_BOOTSTRAP_STEPS) {
    if (done.has(step)) {
      emit({ type: 'step', step, status: 'done' });
      continue;
    }
    if (!deps.isCurrent()) return { status: 'stale' };
    const outdated = deps.outdatedMessage();
    if (outdated) return fail(step, 'client_outdated', outdated);
    if (!deps.isOnline()) return fail(step, 'offline', OFFLINE_FIRST_RUN_TEXT);
    emit({ type: 'step', step, status: 'running' });
    let result: BootstrapStepResult;
    try {
      result = await deps.steps[step]({
        progress: (count, total) => { if (deps.isCurrent()) emit({ type: 'progress', step, done: count, total }); },
      });
    } catch (error) {
      result = { ok: false, error: messageOf(error) };
    }
    // Una respuesta tardía de una sesión anterior nunca se anota ni se muestra.
    if (!deps.isCurrent()) return { status: 'stale' };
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
  // Lo descargado se guarda antes de dar el arranque por terminado: sin disco, la próxima vez se reanuda.
  if (!deps.persist() || !deps.complete()) return fail('save', 'storage_full', STORAGE_FULL_TEXT);
  return { status: 'done' };
}

export interface DeferredDeps {
  steps: Record<DeferredBootstrapStep, () => Promise<{ ok: boolean; error?: string }>>;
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
      try {
        last = await deps.steps[step]();
      } catch (error) {
        last = { ok: false, error: messageOf(error) };
      }
      if (!deps.isCurrent()) return 'stale';
      if (last.ok) break;
      if (tries < attempts) await deps.wait(backoff[Math.min(tries - 1, backoff.length - 1)] ?? 0);
    }
    outcome[step] = last.ok;
    deps.onResult?.(step, { ...last, attempts: tries });
  }
  return outcome;
}

/** Marcador al hidratar. Sin el campo (datos de la 2.17.1 o anteriores) y con usuario recordado: arranque completo. */
export function migrateAccessBootstrap(stored: unknown, hasUser: boolean, scope: string): AccessBootstrap | null {
  if (stored && typeof stored === 'object') {
    const value = stored as Partial<AccessBootstrap>;
    if ((value.status === 'pending' || value.status === 'done') && typeof value.scope === 'string') {
      const completedSteps = Array.isArray(value.completedSteps)
        ? CRITICAL_BOOTSTRAP_STEPS.filter((step) => value.completedSteps!.includes(step))
        : [];
      return { scope: value.scope, status: value.status, completedAt: typeof value.completedAt === 'string' ? value.completedAt : null, completedSteps };
    }
  }
  // Quien ya tenía sesión en la 2.17.1 no ve la puerta ni vuelve a iniciar sesión.
  return hasUser ? { scope, status: 'done', completedAt: null, completedSteps: [...CRITICAL_BOOTSTRAP_STEPS] } : null;
}

/** Marcador al iniciar sesión: el mismo espacio ya configurado no repite la descarga; uno a medias se reanuda. */
export function bootstrapForSignIn(previous: AccessBootstrap | null, scope: string): AccessBootstrap {
  if (previous?.scope === scope) return previous;
  return { scope, status: 'pending', completedAt: null, completedSteps: [] };
}
