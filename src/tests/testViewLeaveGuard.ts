// Guarda común al salir de una vista con cambios sin guardar: cualquier escritura de `activeView` pasa por ella.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { confirmLeave, isLeaveGuarded, leaveToInstall, registerLeaveGuard, shownView, useGuardedView } from '../features/shell/viewLeaveGuard';
import { restoreShownView } from '../features/shell/restoreShownView';
import { useSimulationStore } from '../store/useSimulationStore';
import type { AppView } from '../store/types';
import { UNLOAD_PROMPT, keepWindowOpenWithUnsavedChanges } from '../../electron/window/unloadPrompt';
import { mustFinish } from './support/mustFinish';

const finish = mustFinish('testViewLeaveGuard');
const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8');

/** Pregunta cuya respuesta da la prueba: `answer` falla si nadie preguntó. */
function question() {
  let resolve: ((value: boolean) => void) | null = null;
  const state = {
    asked: 0,
    guard: () => { state.asked++; return new Promise<boolean>((done) => { resolve = done; }); },
    answer: (value: boolean) => { assert.ok(resolve, 'nadie preguntó'); resolve(value); resolve = null; },
  };
  return state;
}

/** Lo mínimo de un DOM para montar un componente que no pinta nada: aquí interesa el hook real con sus efectos. */
function fakeContainer(): HTMLElement {
  const node: Record<string, unknown> = { nodeType: 1, nodeName: 'DIV', tagName: 'DIV', namespaceURI: 'http://www.w3.org/1999/xhtml', addEventListener() {}, removeEventListener() {}, textContent: '' };
  node.ownerDocument = { nodeType: 9, nodeName: '#document', defaultView: globalThis.window, addEventListener() {}, removeEventListener() {}, activeElement: null };
  return node as unknown as HTMLElement;
}

async function run() {
  const listeners: ((event: { preventDefault(): void; returnValue?: unknown }) => void)[] = [];
  (globalThis as { window?: unknown }).window = {
    HTMLIFrameElement: class {},
    addEventListener: (type: string, listener: never) => { if (type === 'beforeunload' && !listeners.includes(listener)) listeners.push(listener); },
    removeEventListener: (_type: string, listener: never) => { const at = listeners.indexOf(listener); if (at >= 0) listeners.splice(at, 1); },
  };
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

  // ── 1. Sin guarda se navega como siempre ───────────────────────────────────────────────────────────────────────────
  assert.equal(isLeaveGuarded(), false);
  assert.equal(shownView('companies-hub', 'clients-hub'), 'clients-hub');
  assert.equal(await confirmLeave(), true);

  // ── 2. Con guarda: la vista se queda hasta que se responda; dos salidas seguidas comparten una sola pregunta ────────
  const draft = question();
  registerLeaveGuard(draft.guard);
  assert.equal(shownView('companies-hub', 'clients-hub'), 'companies-hub');
  const first = confirmLeave(), second = confirmLeave();
  assert.equal(draft.asked, 1);
  draft.answer(false);
  assert.deepEqual([await first, await second], [false, false]);
  const again = confirmLeave();
  assert.equal(draft.asked, 2, 'ya respondida, la siguiente salida vuelve a preguntar');
  draft.answer(true);
  assert.equal(await again, true);

  // Recargar o cerrar la pestaña avisa solo mientras haya cambios.
  assert.equal(listeners.length, 1);
  let prevented = 0;
  listeners[0]({ preventDefault: () => { prevented++; } });
  assert.equal(prevented, 1);
  registerLeaveGuard(null);
  assert.equal(listeners.length, 0);
  assert.equal(shownView('companies-hub', 'clients-hub'), 'clients-hub');

  // ── 3. El hook real: retiene la vista, la restaura al cancelar y suelta la guarda al salir ───────────────────────────
  const restored: AppView[] = [];
  let painted: AppView | undefined;
  const Probe = ({ requested }: { requested: AppView }) => { painted = useGuardedView(requested, (view) => { restored.push(view); }); return null; };
  const reactRoot = createRoot(fakeContainer());
  const request = (requested: AppView) => act(async () => { reactRoot.render(createElement(Probe, { requested })); });
  await request('companies-hub');
  const page = question();
  registerLeaveGuard(page.guard);
  await request('clients-hub');
  assert.deepEqual([painted, page.asked, restored], ['companies-hub', 1, []]);
  await act(async () => { page.answer(false); });
  assert.deepEqual([painted, restored, isLeaveGuarded()], ['companies-hub', ['companies-hub'], true], 'quedarse restaura la vista y sigue protegida');
  await request('companies-hub');
  await request('clients-hub');
  assert.equal(page.asked, 2);
  await act(async () => { page.answer(true); });
  assert.deepEqual([painted, restored.length, isLeaveGuarded()], ['clients-hub', 1, false], 'salir suelta la guarda y pinta la vista pedida');
  await act(async () => { reactRoot.unmount(); });

  // Lo que hace `App` al quedarse: la papelera es otra bandera y también vuelve a su sitio.
  useSimulationStore.setState({ activeView: 'dashboard', isTrashActive: true });
  restoreShownView('companies-hub');
  assert.deepEqual([useSimulationStore.getState().activeView, useSimulationStore.getState().isTrashActive], ['companies-hub', false]);
  const app = read('../App.tsx');
  assert.match(app, /const view = useGuardedView\(activeView, restoreShownView\)/);
  assert.ok(!/\{\(?activeView === /.test(app), 'ninguna vista se monta por `activeView` sin pasar por la guarda');

  // ── 4. Instalar una actualización pregunta ANTES de lanzar el instalador, y una sola vez ─────────────────────────────
  const order: string[] = [];
  const pending = question();
  const guard = () => { order.push('pregunta'); return pending.guard(); };
  const install = (result?: { success: boolean }) => async () => { order.push(`instala:${isLeaveGuarded() || listeners.length > 0 ? 'con aviso' : 'sin aviso'}`); return result; };
  registerLeaveGuard(guard);
  const cancelled = leaveToInstall(install());
  assert.deepEqual(order, ['pregunta'], 'nada se instala antes de responder');
  pending.answer(false);
  await cancelled;
  assert.deepEqual([order, isLeaveGuarded(), listeners.length], [['pregunta'], true, 1], 'cancelar no instala y todo sigue protegido');
  // Si la instalación falla la app sigue abierta: el borrador vuelve a estar protegido, o no si ya no lo hay.
  const failing = async (during: () => void, outcome: () => Promise<{ success: boolean }>) => {
    const attempt = leaveToInstall(async () => { during(); return outcome(); });
    if (isLeaveGuarded()) pending.answer(true);
    await attempt.catch(() => undefined);
  };
  await failing(() => {}, async () => ({ success: false }));
  assert.deepEqual([isLeaveGuarded(), listeners.length], [true, 1]);
  await failing(() => {}, async () => { throw new Error('IPC'); });
  assert.deepEqual([isLeaveGuarded(), listeners.length], [true, 1]);
  await failing(() => registerLeaveGuard(null), async () => ({ success: false }));
  assert.deepEqual([isLeaveGuarded(), listeners.length], [false, 0], 'no resucita la guarda de una página cerrada');
  // Dos clics seguidos: una pregunta y una instalación.
  registerLeaveGuard(guard);
  order.length = 0;
  const twice = [leaveToInstall(install({ success: true })), leaveToInstall(install({ success: true }))];
  pending.answer(true);
  await Promise.all(twice);
  assert.deepEqual(order, ['pregunta', 'instala:sin aviso'], 'el cierre que sigue no encuentra `beforeunload`');
  // La app se está cerrando: lo que la página registre mientras tanto no reactiva el aviso.
  registerLeaveGuard(guard);
  assert.deepEqual([isLeaveGuarded(), listeners.length], [false, 0]);

  // Todos los disparadores de instalación pasan por ahí.
  const modal = read('../components/common/UpdateModal.tsx');
  for (const call of ['quitAndInstall', 'installLinuxPackage'])
    assert.deepEqual(modal.match(new RegExp(`.*electronAPI\\.${call}\\(`, 'g'))?.map((line) => /leaveToInstall\(\(\) =>/.test(line)), [true], call);

  // ── 5. Electron no pregunta por su cuenta (cancelaría el cierre en silencio): lo hace el proceso principal ───────────
  // El orden completo, con el proceso principal real, en testElectronQuitLifecycle.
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
  finish();
}
run().catch((error) => { console.error(error); process.exit(1); });
