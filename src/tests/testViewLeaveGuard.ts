// Guarda común al salir de una vista con cambios sin guardar: cualquier escritura de `activeView` pasa por ella.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { confirmLeave, isLeaveGuarded, registerLeaveGuard, shownView } from '../features/shell/viewLeaveGuard';
import { UNLOAD_PROMPT, keepWindowOpenWithUnsavedChanges } from '../../electron/window/unloadPrompt';

const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8');

async function run() {
  const listeners: ((event: { preventDefault(): void; returnValue?: unknown }) => void)[] = [];
  (globalThis as { window?: unknown }).window = {
    addEventListener: (type: string, listener: never) => { assert.equal(type, 'beforeunload'); if (!listeners.includes(listener)) listeners.push(listener); },
    removeEventListener: (_type: string, listener: never) => { const at = listeners.indexOf(listener); if (at >= 0) listeners.splice(at, 1); },
  };
  // Sin guarda: se navega como siempre.
  assert.equal(isLeaveGuarded(), false);
  assert.equal(shownView('companies-hub', 'clients-hub'), 'clients-hub');
  assert.equal(await confirmLeave(), true);

  // Con guarda: la vista se queda hasta que se responda; dos salidas seguidas comparten una sola pregunta.
  let asked = 0;
  let answer!: (value: boolean) => void;
  registerLeaveGuard(() => { asked++; return new Promise((resolve) => { answer = resolve; }); });
  assert.equal(shownView('companies-hub', 'clients-hub'), 'companies-hub');
  const first = confirmLeave(), second = confirmLeave();
  answer(false);
  assert.deepEqual([await first, await second, asked], [false, false, 1]);
  const again = confirmLeave();
  answer(true);
  assert.equal(await again, true);
  assert.equal(asked, 2);

  // Recargar o cerrar la pestaña avisa solo mientras haya cambios.
  assert.equal(listeners.length, 1);
  let prevented = 0;
  listeners[0]({ preventDefault: () => { prevented++; } });
  assert.equal(prevented, 1);
  registerLeaveGuard(null);
  assert.equal(listeners.length, 0);
  assert.equal(shownView('companies-hub', 'clients-hub'), 'clients-hub');

  // Electron no pregunta por su cuenta (cancelaría el cierre en silencio): lo hace el proceso principal.
  let handler!: (event: { preventDefault(): void }) => void;
  let choice = 0;
  const shown: unknown[] = [];
  keepWindowOpenWithUnsavedChanges({ on: (event, listener) => { assert.equal(event, 'will-prevent-unload'); handler = listener; } }, (options) => { shown.push(options); return choice; });
  let left = 0;
  handler({ preventDefault: () => { left++; } });
  assert.equal(left, 0, 'Cancelar deja la ventana abierta');
  choice = 1;
  handler({ preventDefault: () => { left++; } });
  assert.equal(left, 1, 'Salir sin guardar la cierra');
  assert.deepEqual(shown[0], UNLOAD_PROMPT);
  assert.deepEqual([UNLOAD_PROMPT.defaultId, UNLOAD_PROMPT.cancelId], [0, 0]);

  // La vista que pinta App es la retenida, también para la cabecera.
  const app = read('../App.tsx');
  assert.match(app, /const view = useGuardedView\(activeView/);
  assert.ok(!/\{\(?activeView === /.test(app), 'ninguna vista se monta por `activeView` sin pasar por la guarda');
  console.log('testViewLeaveGuard: OK');
}
run().catch((error) => { console.error(error); process.exit(1); });
