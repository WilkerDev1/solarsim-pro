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
import { loadWebRuntimeConfig } from './platform/runtime'
import { installPreloadErrorRecovery } from './platform/preloadRecovery'

installPreloadErrorRecovery();

/**
 * En web, `/runtime-config.json` fija la API y el visor antes de crear el store (que hidrata al importarse): por eso
 * App se importa después. Sin archivo (Vite en desarrollo, Electron) vale lo predeterminado al instante o tras el
 * tiempo corto de `loadWebRuntimeConfig`.
 */
async function boot(): Promise<void> {
  await loadWebRuntimeConfig();
  const [{ default: App }, { PlatformShell }] = await Promise.all([import('./App.tsx'), import('./platform/PlatformShell')]);

  // Solo desarrollo: `window.solarsimFeedbackQA` para ver el resaltado del dock y la tarjeta de cambio del asistente a mano (docs/QA.md).
  if (import.meta.env.DEV) void import('./features/assistantFeedback/devHook').then((hook) => hook.installAssistantFeedbackDevHook());
  // Solo desarrollo: `window.solarsimSessionQA` simula una sesión expirada contra un servidor ficticio (docs/RESTRICTIONS_AND_ERRORS.md).
  if (import.meta.env.DEV) void import('./features/session/devHook').then((hook) => hook.installSessionDevHook());

  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <PlatformShell>
        <App />
      </PlatformShell>
    </React.StrictMode>,
  )
}

void boot();
