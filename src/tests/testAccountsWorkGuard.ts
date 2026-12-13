// Salir de «Cuentas» con un envío en marcha: se espera el resultado y solo se pregunta si queda algo que perder.
import assert from 'node:assert/strict';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { confirmQueue } from '../components/common/confirmAction';
import { useWorkGuard, type TrackWork } from '../features/accounts/useWorkGuard';
import { confirmLeave, isLeaveGuarded, registerLeaveGuard } from '../features/shell/viewLeaveGuard';
import { mustFinish } from './support/mustFinish';

const finish = mustFinish('testAccountsWorkGuard');
function fakeContainer(): HTMLElement {
  const node: Record<string, unknown> = { nodeType: 1, nodeName: 'DIV', tagName: 'DIV', namespaceURI: 'http://www.w3.org/1999/xhtml', addEventListener() {}, removeEventListener() {}, textContent: '' };
  node.ownerDocument = { nodeType: 9, nodeName: '#document', defaultView: globalThis.window, addEventListener() {}, removeEventListener() {}, activeElement: null };
  return node as unknown as HTMLElement;
}

async function run() {
  (globalThis as { window?: unknown }).window = { HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} };
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  let question: string | null = null;
  let track!: TrackWork;
  let working = false;
  const Probe = () => { ({ track, working } = useWorkGuard(registerLeaveGuard, question ? { title: question, message: question } : null)); return null; };
  const root = createRoot(fakeContainer());
  const render = (next: string | null) => act(async () => { question = next; root.render(createElement(Probe)); });
  /** Envío cuyo final decide la prueba; `after` es lo que queda pintado con su resultado. */
  const send = async () => {
    let end!: (failure: string | null) => void;
    await act(async () => { void track(() => new Promise((resolve) => { end = resolve; })); });
    return (failure: string | null, after: string | null) => act(async () => { question = after; end(failure); });
  };
  const leave = async () => { let answer: boolean | undefined; await act(async () => { void confirmLeave().then((value) => { answer = value; }); }); return () => answer; };
  const asked = () => confirmQueue.current()?.title ?? null;
  const reply = (value: boolean) => act(async () => { confirmQueue.resolve(value); });

  // ── Sin nada a medias no hay guarda.
  await render(null);
  assert.equal(isLeaveGuarded(), false);

  // ── Termina bien: se esperó sin preguntar y se sale.
  await render('borrador');
  let end = await send();
  assert.deepEqual([working, isLeaveGuarded()], [true, true]);
  let answer = await leave();
  assert.deepEqual([asked(), answer()], [null, undefined], 'con el envío en marcha no se pregunta: se espera');
  await end(null, null);
  assert.deepEqual([asked(), answer(), working, isLeaveGuarded()], [null, true, false, false]);

  // ── La cuenta se creó: su contraseña temporal quedó a la vista y salir la perdería.
  await render('borrador');
  end = await send();
  answer = await leave();
  await end(null, 'contraseña temporal');
  assert.equal(asked(), 'contraseña temporal');
  await reply(false);
  assert.deepEqual([answer(), isLeaveGuarded()], [false, true]);

  // ── Falla: un formulario pregunta por su borrador; una acción directa, por el propio fallo.
  await render('borrador');
  end = await send();
  answer = await leave();
  await end('Sin conexión.', 'borrador');
  assert.equal(asked(), 'borrador');
  await reply(true);
  assert.equal(answer(), true);
  await render(null);
  end = await send();
  assert.equal(isLeaveGuarded(), true, 'una acción directa también protege mientras dura');
  answer = await leave();
  await end('Sin conexión.', null);
  assert.equal(asked(), 'El cambio no se completó');
  assert.match(confirmQueue.current()!.message, /^Sin conexión\./);
  await reply(false);
  assert.equal(answer(), false);
  assert.equal(isLeaveGuarded(), false, 'el fallo ya se vio');

  // ── Un segundo envío con otro en marcha no empieza: el primero sigue siendo el que se espera.
  await render(null);
  end = await send();
  let second: unknown;
  let started = false;
  await act(async () => { second = await track(async () => { started = true; return null; }); });
  assert.deepEqual([started, second, working], [false, false, true], 'el segundo se rechaza y lo dice');
  answer = await leave();
  assert.equal(answer(), undefined, 'salir sigue esperando al primero');
  await end(null, 'contraseña temporal');
  assert.equal(asked(), 'contraseña temporal');
  await reply(false);
  let third: unknown;
  await act(async () => { third = await track(async () => null); });
  assert.equal(third, true, 'terminado el primero, se puede enviar otro');
  await render(null);

  // ── La página se cierra por fuerza (otra cuenta) mientras se espera: nadie se queda colgado.
  end = await send();
  answer = await leave();
  await act(async () => { root.unmount(); });
  await act(async () => { end(null, null); });
  assert.deepEqual([asked(), answer(), isLeaveGuarded()], [null, true, false]);
  finish();
  process.exit(0);
}
run().catch((error) => { console.error(error); process.exit(1); });
