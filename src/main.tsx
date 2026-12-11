// Polyfills universales de Promises para Electron / Chromium y navegadores
if (typeof (Promise as any).withResolvers !== 'function') {
  (Promise as any).withResolvers = function <T>() {
    let resolve!: (value: T | PromiseLike<T>) => void;
    let reject!: (reason?: any) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  };
}

if (typeof (Promise as any).try !== 'function') {
  (Promise as any).try = function (fn: any, ...args: any[]) {
    return new Promise((resolve, reject) => {
      try {
        resolve(fn(...args));
      } catch (err) {
        reject(err);
      }
    });
  };
}

import React from 'react'
import ReactDOM from 'react-dom/client'
import './index.css'
import { isWebRuntime, loadWebRuntimeConfig } from './platform/runtime'
import { installPreloadErrorRecovery } from './platform/preloadRecovery'
import { startWebWriterLock } from './platform/webStorageGuard'
import { isQaFixtureContext } from './features/session/accessGate'

installPreloadErrorRecovery();

function renderBootError(title: string, detail: string): void {
  const rootEl = document.getElementById('root');
  if (!rootEl) return;
  ReactDOM.createRoot(rootEl).render(
    <div className="flex min-h-[100dvh] items-center justify-center bg-[#f6f8fa] p-6 text-[#182230] dark:bg-[#141619] dark:text-[#f1f3f5]">
      <div role="alert" className="w-full max-w-md rounded-xl border border-[#dce2e8] bg-white p-6 shadow-lg dark:border-[#363b43] dark:bg-[#1c1f23]">
        <h1 className="m-0 text-lg font-semibold">{title}</h1>
        <p className="m-0 mt-2 text-sm text-[#536174] dark:text-[#abb4c0]">{detail}</p>
        <div className="mt-5 flex justify-end">
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="rounded-lg bg-[#087b58] px-4 py-2 text-sm font-semibold text-white hover:bg-[#066344]"
          >
            Reintentar
          </button>
        </div>
      </div>
    </div>,
  );
}

/**
 * En web, `/runtime-config.json` fija la API y el visor antes de crear el store (que hidrata al importarse), y el
 * cerrojo de pestaña única se adquiere (o roba tras «Usar en esta pestaña») antes de leer `localStorage`. En compilación
 * web estricta, un fallo al cargar `/runtime-config.json` detiene el arranque para nunca caer a producción por error.
 */
async function boot(): Promise<void> {
  const config = await loadWebRuntimeConfig();
  if (config.source === 'failed') {
    renderBootError(
      'No se pudo cargar la configuración del entorno',
      'Comprueba tu conexión y recarga la página para volver a intentarlo.',
    );
    return;
  }
  if (isWebRuntime() && !isQaFixtureContext()) {
    await startWebWriterLock();
  }
  const [{ default: App }, { PlatformShell }] = await Promise.all([import('./App.tsx'), import('./platform/PlatformShell')]);

  // Solo desarrollo: `window.solarsimFeedbackQA` para ver el resaltado del dock y la tarjeta de cambio del asistente a mano (docs/QA.md).
  if (import.meta.env.MODE === 'development') void import('./features/assistantFeedback/devHook').then((hook) => hook.installAssistantFeedbackDevHook());
  // Solo desarrollo: `window.solarsimSessionQA` simula una sesión expirada contra un servidor ficticio (docs/RESTRICTIONS_AND_ERRORS.md).
  if (import.meta.env.MODE === 'development') void import('./features/session/devHook').then((hook) => hook.installSessionDevHook());

  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <PlatformShell>
        <App />
      </PlatformShell>
    </React.StrictMode>,
  )
}

void boot().catch(() => {
  renderBootError(
    'No se pudo iniciar SolarSim',
    'Hubo un problema al cargar la aplicación. Recarga la página para reintentar.',
  );
});
