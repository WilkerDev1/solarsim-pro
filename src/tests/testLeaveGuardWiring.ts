// Lo que conecta la guarda de salida con la interfaz: «Cerrar Sesión», cambiar de servidor, instalar y el guardado en vuelo.
// Componentes reales, con sus hooks y manejadores (support/mountedTree); el recorrido en el navegador: e2e/09-company-brand.
import './support/cssStub';
import './support/assetStub';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { confirmQueue } from '../components/common/confirmAction';
import { registerLeaveGuard, confirmLeave, isLeaveGuarded, useLeaveButton, waitForSave } from '../features/shell/viewLeaveGuard';
import { CompanyService } from '../services/companyService';
import { SyncService } from '../services/syncService';
import { useSimulationStore as store } from '../store/useSimulationStore';
import { fakeWindow, mountTree, textOf } from './support/mountedTree';
import { mustFinish } from './support/mustFinish';

const finish = mustFinish('testLeaveGuardWiring');
const ORG = 'org-electsun-qa', SERVER = 'https://wiring.invalid', OTHER = 'https://otro.invalid';
const WAITING = 'Esperando a que termine el guardado…';
const signIn = (authToken: string | null = 'token') => store.getState().setSyncSettings({
  serverUrl: SERVER, authToken, autoSyncEnabled: false, currentUser: { id: 'u', name: 'Persona QA', email: 'qa@example.test', role: 'ADMIN', organizationId: ORG },
});
const user = () => store.getState().syncSettings.currentUser?.id;

async function run() {
  const installs: string[] = [];
  let installed: (result: { success: boolean }) => void = () => {};
  let updateStatus: (info: { state: string; error?: string; version?: string }) => void = () => {};
  const bridge = {
    getAppVersion: async () => '1.0.0', getPlatformInfo: async () => ({ platform: 'linux', isAppImage: false, isArchLinux: false, isDebian: true }),
    onUpdateStatus: (listener: typeof updateStatus) => { updateStatus = listener; return () => {}; },
    quitAndInstall: async () => { installs.push('windows'); return { success: true }; },
    installLinuxPackage: (type: string) => { installs.push(type); return new Promise((resolve) => { installed = resolve as never; }); },
  };
  fakeWindow();
  const { ProfileSection } = await import('../components/settings/sections/ProfileSection');
  const { IntegrationsSection } = await import('../components/settings/sections/IntegrationsSection');
  const { CompanyBrandPage } = await import('../components/companies/CompanyBrandPage');
  const update = await import('../components/common/UpdateModal');
  // Con el puente de Electron el servidor queda fijado en producción y no se cambia: solo lo ve la ventana de actualización.
  const UpdateModal: typeof update.UpdateModal = (props) => {
    Object.assign(globalThis.window, { electronAPI: bridge });
    try { return update.UpdateModal(props); } finally { delete globalThis.window.electronAPI; }
  };

  // ── 1. «Cerrar Sesión» e «Iniciar con otra cuenta» preguntan antes ───────────────────────────────────────────────────
  for (const [label, token] of [['Cerrar Sesión', 'token'], ['Iniciar con otra cuenta', null]] as const) {
    signIn(token);
    let asked = 0, answer!: (leave: boolean) => void;
    registerLeaveGuard(() => { asked++; return new Promise((resolve) => { answer = resolve; }); });
    const settings = await mountTree(ProfileSection, {});
    await settings.fire(() => settings.button(label).props.onClick());
    assert.deepEqual([asked, user()], [1, 'u'], `${label}: pregunta con la sesión todavía abierta`);
    await settings.fire(() => answer(false));
    assert.equal(user(), 'u', `${label}: cancelar conserva la sesión`);
    await settings.fire(() => settings.button(label).props.onClick());
    await settings.fire(() => answer(true));
    assert.equal(user(), undefined, `${label}: aceptar la cierra`);
    await settings.unmount();
    registerLeaveGuard(null);
  }

  // ── 2. Cambiar de servidor cierra la sesión: pregunta antes de aplicarlo ─────────────────────────────────────────────
  const testConnection = SyncService.testConnection;
  try {
    SyncService.testConnection = async () => ({ online: true, latencyMs: 1 });
    signIn();
    let asked = 0, answer!: (leave: boolean) => void;
    registerLeaveGuard(() => { asked++; return new Promise((resolve) => { answer = resolve; }); });
    const settings = await mountTree(IntegrationsSection, {});
    const url = () => settings.find((node) => node.type === 'input' && node.props.placeholder === 'https://solarsim.electsun.net', 'dirección del servidor').props;
    const ping = () => settings.fire(() => settings.button('Ping').props.onClick());
    await ping();
    assert.deepEqual([asked, user()], [0, 'u'], 'probar el mismo servidor no pregunta');
    await settings.fire(() => url().onChange({ target: { value: `${OTHER}/` } }));
    await ping();
    assert.deepEqual([asked, store.getState().syncSettings.serverUrl, user()], [1, SERVER, 'u'], 'pregunta antes de aplicar la dirección nueva');
    await settings.fire(() => answer(false));
    assert.deepEqual([store.getState().syncSettings.serverUrl, user(), url().value], [SERVER, 'u', SERVER], 'cancelar deja el servidor, la sesión y el campo como estaban');
    assert.ok(!settings.has('Servidor en línea'), 'sin dar por conectado un servidor que no se usa');
    await settings.fire(() => url().onChange({ target: { value: OTHER } }));
    await ping();
    await settings.fire(() => answer(true));
    assert.deepEqual([store.getState().syncSettings.serverUrl, user()], [OTHER, undefined], 'aceptar lo cambia');
    assert.ok(settings.has('Servidor en línea'));
    // Un servidor que no responde no se aplica: nada que preguntar.
    SyncService.testConnection = async () => ({ online: false, latencyMs: 1 });
    await settings.fire(() => signIn());
    await settings.fire(() => url().onChange({ target: { value: OTHER } }));
    await ping();
    assert.deepEqual([asked, user()], [2, 'u']);
    await settings.unmount();
  } finally { SyncService.testConnection = testConnection; registerLeaveGuard(null); }

  // ── 2b. El botón que sale: un clic repetido no repite la salida, y un guardado que falla no deja pegada la espera ──────────
  {
    let leaves = 0, release!: () => void;
    let press!: ReturnType<typeof useLeaveButton>['press'];
    const Exit = () => {
      const button = useLeaveButton();
      press = button.press;
      return createElement('button', { onClick: () => button.press(() => { leaves++; return new Promise<void>((done) => { release = done; }); }) }, button.waiting ? WAITING : 'Salir');
    };
    const exit = await mountTree(Exit, {});
    await exit.fire(() => exit.button('Salir').props.onClick());
    await exit.fire(() => exit.button('Salir').props.onClick());
    await exit.fire(() => press(async () => { leaves++; }));
    assert.equal(leaves, 1, 'mientras la salida sigue en marcha, otro clic no la repite');
    await exit.fire(() => release());
    await exit.fire(() => exit.button('Salir').props.onClick());
    assert.equal(leaves, 2, 'terminada la salida, se puede volver a pulsar');
    // Un guardado que lanza una excepción también tiene que soltar la espera.
    await exit.fire(() => exit.button('Salir').props.onClick());
    let fail!: (error: Error) => void, crashing!: Promise<string>;
    await exit.fire(() => { crashing = waitForSave(new Promise<never>((_, reject) => { fail = reject; })).catch((error: Error) => error.message); });
    assert.equal(exit.has(WAITING), true, 'pulsado y con un guardado en vuelo, se espera');
    await exit.fire(() => fail(new Error('Excepción QA')));
    assert.equal(await crashing, 'Excepción QA');
    assert.equal(exit.has(WAITING), false, 'el guardado terminó con una excepción: el botón recupera su texto');
    await exit.fire(() => release());
    await exit.unmount();
  }

  // ── 3. Con el guardado en vuelo se espera su resultado, y el botón pulsado lo dice ───────────────────────────────────
  const originals = { profile: CompanyService.profile, saveProfile: CompanyService.saveProfile };
  const server = { version: 6, profile: { name: 'Electsun S.R.L.' } };
  let respond!: (ok: boolean) => void;
  CompanyService.profile = async () => ({ success: true, organizationId: ORG, version: server.version, profile: { ...server.profile } });
  CompanyService.saveProfile = async (_server, _token, profile) => {
    if (!(await new Promise<boolean>((resolve) => { respond = resolve; }))) return { success: false, status: 500, error: 'Fallo QA' };
    server.version++;
    Object.assign(server.profile, profile);
    return { success: true, organizationId: ORG, version: server.version, profile: { ...server.profile } };
  };
  try {
    signIn();
    await store.getState().syncOrganizationCompanyProfile();
    const page = await mountTree(CompanyBrandPage, { registerLeaveGuard });
    let phone = 0;
    const startSaving = async () => {
      await page.fire(() => page.find((node) => node.props.id === 'cb-phone', 'Teléfono').props.onChange({ target: { value: `809-111-000${++phone}` } }));
      await page.fire(() => page.find((node) => node.type === 'form', 'formulario').props.onSubmit({ preventDefault() {} }));
      assert.ok(isLeaveGuarded() && page.has('Guardando…'), 'el PATCH está en camino');
    };

    await startSaving();
    let left: boolean | undefined;
    await page.fire(() => confirmLeave().then((leave) => { left = leave; }));
    assert.deepEqual([confirmQueue.current(), left], [null, undefined], 'con el PATCH en camino ni se pregunta ni se sale');
    await page.fire(() => respond(true));
    assert.deepEqual([confirmQueue.current(), left], [null, true], 'guardado: se sale sin preguntar');
    await startSaving();
    left = undefined;
    await page.fire(() => confirmLeave().then((leave) => { left = leave; }));
    await page.fire(() => respond(false));
    assert.equal(confirmQueue.current()?.title, 'Descartar cambios', 'si falla, entonces sí se pregunta');
    await page.fire(() => confirmQueue.resolve(false));
    assert.equal(left, false);

    const settings = await mountTree(ProfileSection, {});
    const integrations = await mountTree(IntegrationsSection, {});
    store.setState({ isUpdateModalOpen: true, updateInfo: { state: 'downloaded', version: '9.9.9' } });
    const modal = await mountTree(UpdateModal, {});
    const waitingIn = () => [settings, integrations, modal].map((view) => view.has(WAITING));
    SyncService.testConnection = async () => ({ online: true, latencyMs: 1 });
    await integrations.fire(() => integrations.find((node) => node.type === 'input' && node.props.placeholder === 'https://solarsim.electsun.net', 'dirección').props.onChange({ target: { value: OTHER } }));
    const pressed = [() => settings.button('Cerrar Sesión'), () => integrations.button('Ping'), () => modal.button('Reiniciar e Instalar Ahora')];
    for (const [at, button] of pressed.entries()) {
      await startSaving();
      assert.deepEqual(waitingIn(), [false, false, false], 'guardar, sin más, no cambia esos botones');
      const props = button().props;
      await page.fire(() => props.onClick());
      assert.deepEqual(waitingIn(), [0, 1, 2].map((view) => view === at), 'solo el botón pulsado dice a qué espera');
      const waiting = [settings, integrations, modal][at].button(WAITING);
      assert.equal(waiting.props['aria-busy'], true);
      assert.ok(textOf(waiting.props.children).includes(WAITING));
      // Otro clic mientras espera no repite la salida.
      await page.fire(() => waiting.props.onClick());
      await page.fire(() => respond(false));
      assert.deepEqual([waitingIn(), !!confirmQueue.current()], [[false, false, false], true], 'sin guardado que esperar, vuelve su texto y se pregunta');
      await page.fire(() => confirmQueue.resolve(false));
      assert.equal(confirmQueue.current(), null, 'una sola pregunta');
      assert.deepEqual([user(), store.getState().syncSettings.serverUrl, installs], ['u', SERVER, []], 'cancelar no sale por ningún camino');
      await page.fire(() => page.button('Descartar').props.onClick());
    }

    // ── 4. Linux: mientras se descarga e instala, el borrador sigue protegido y el botón no dice que espere un guardado ──
    await modal.fire(() => store.setState({ updateInfo: { state: 'available', version: '9.9.9' } }));
    await modal.fire(() => modal.button('Actualizar con 1 Clic (.deb)').props.onClick());
    assert.deepEqual(installs, ['deb'], 'sin cambios, instala sin preguntar');
    await page.fire(() => page.find((node) => node.props.id === 'cb-phone', 'Teléfono').props.onChange({ target: { value: '809-999-9999' } }));
    assert.equal(isLeaveGuarded(), true, 'lo escrito después de aceptar también se protege');
    await settings.fire(() => settings.button('Cerrar Sesión').props.onClick());
    assert.equal(confirmQueue.current()?.title, 'Descartar cambios');
    await settings.fire(() => confirmQueue.resolve(false));
    assert.equal(user(), 'u');
    // Otra salida que espera un guardado: solo su botón lo dice, no el de instalar, que ya pasó la guarda.
    await page.fire(() => page.find((node) => node.type === 'form', 'formulario').props.onSubmit({ preventDefault() {} }));
    assert.ok(page.has('Guardando…'), 'el PATCH está en camino');
    await settings.fire(() => settings.button('Cerrar Sesión').props.onClick());
    assert.deepEqual([settings.has(WAITING), modal.has(WAITING)], [true, false], 'solo el botón cuya salida espera al guardado lo dice');
    await page.fire(() => respond(true));
    await settings.fire(() => settings.has(WAITING));
    assert.equal(confirmQueue.current(), null, 'guardado: la salida sigue sin preguntar');
    await settings.fire(() => undefined);
    await modal.fire(() => installed({ success: false }));
    assert.ok(isLeaveGuarded() && page.has('1 cambio sin guardar'), 'Polkit cancelado: el borrador sigue ahí');

    // ── 5. Windows: el instalador «arrancó» (success) pero el actualizador emite «error» y la app sigue abierta ───────────
    const installNow = async () => {
      await modal.fire(() => store.setState({ updateInfo: { state: 'downloaded', version: '9.9.9' } }));
      await modal.fire(() => modal.button('Reiniciar e Instalar Ahora').props.onClick());
      await modal.fire(() => confirmQueue.resolve(true));
    };
    await installNow();
    assert.deepEqual(installs, ['deb', 'windows']);
    await installNow();
    assert.deepEqual(installs, ['deb', 'windows'], 'con el instalador en marcha, otro clic no lo lanza otra vez');
    await modal.fire(() => updateStatus({ state: 'error', error: 'Sin instalador' }));
    assert.ok(isLeaveGuarded() && page.has('1 cambio sin guardar'), 'el error no suelta la guarda del borrador');
    await installNow();
    assert.deepEqual(installs, ['deb', 'windows', 'windows'], 'tras el error, «Reiniciar e Instalar Ahora» vuelve a responder');
    for (const view of [settings, integrations, modal, page]) await view.unmount();
  } finally { Object.assign(CompanyService, originals); SyncService.testConnection = testConnection; }
  finish();
}
run().catch((error) => { console.error(error); process.exit(1); });
