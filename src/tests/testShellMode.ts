// Shell responsivo (web móvil): Electron siempre es escritorio; en web el umbral es 1024 px. Puro, sin DOM.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DESKTOP_SHELL_MIN_PX, effectiveMobileSurface, keyboardInset, pdfCanvasScale, shellChrome, shellMode } from '../features/shell/shellMode';
import { MAIN_WINDOW_MIN_SIZE } from '../../electron/window/windowLayout';

assert.equal(DESKTOP_SHELL_MIN_PX, 1024);

// Electron: escritorio a cualquier ancho, también en pantalla dividida estrecha y con la ventana al mínimo.
for (const width of [320, 360, 390, 640, MAIN_WINDOW_MIN_SIZE.width, 768, 960, 1023, 1024, 1280, 1920]) {
  assert.equal(shellMode({ viewportWidth: width, isElectron: true }), 'desktop', `Electron a ${width} px`);
}
// Web: escritorio desde 1024 px.
for (const width of [1024, 1280, 1920]) assert.equal(shellMode({ viewportWidth: width, isElectron: false }), 'desktop', `web a ${width} px`);
// Web: móvil por debajo.
for (const width of [360, 390, 768, 1023]) assert.equal(shellMode({ viewportWidth: width, isElectron: false }), 'mobile', `web a ${width} px`);
// Sin ancho medible (sin ventana), escritorio: nunca la portada móvil por un fallo de medida.
assert.equal(shellMode({ viewportWidth: Number.NaN, isElectron: false }), 'desktop');

// Cromo de cada shell.
assert.deepEqual(shellChrome('desktop'), { primaryDock: true, mobileTopBar: false, mobileNavDrawer: false, assistantHome: false });
assert.deepEqual(shellChrome('mobile'), { primaryDock: false, mobileTopBar: true, mobileNavDrawer: true, assistantHome: true });

// Superficie móvil: sin asistente disponible solo queda la vista.
assert.equal(effectiveMobileSurface({ surface: 'chat', assistantAvailable: true }), 'chat');
assert.equal(effectiveMobileSurface({ surface: 'view', assistantAvailable: true }), 'view');
assert.equal(effectiveMobileSurface({ surface: 'chat', assistantAvailable: false }), 'view');

// Teclado virtual: lo que tapa por abajo; nunca negativo.
assert.equal(keyboardInset({ innerHeight: 844, viewportHeight: 508, offsetTop: 0 }), 336);
assert.equal(keyboardInset({ innerHeight: 844, viewportHeight: 844, offsetTop: 0 }), 0);
assert.equal(keyboardInset({ innerHeight: 844, viewportHeight: 508, offsetTop: 400 }), 0);
assert.equal(keyboardInset({ innerHeight: Number.NaN, viewportHeight: 508, offsetTop: 0 }), 0);

// Hoja del documento en móvil: cabe entera a lo ancho, nunca se amplía.
assert.equal(pdfCanvasScale(390), Math.round(((390 - 24) / 850) * 1000) / 1000);
assert.ok(pdfCanvasScale(360) * 850 <= 360 - 24 + 0.5);
assert.equal(pdfCanvasScale(1023), 1);
assert.equal(pdfCanvasScale(200), 0.3);
assert.equal(pdfCanvasScale(Number.NaN), 1);

// El hook mide el ancho con `shellMode` y la plataforma con `isElectron()` (nunca `window.electronAPI`, testPlatformSuite, sección PlatformRuntime).
const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8');
const hook = read('../features/shell/useShellMode.ts');
assert.match(hook, /shellMode\(\{ viewportWidth: width\(\), isElectron: isElectron\(\) \}\)/);
assert.match(hook, /matchMedia/);
assert.match(hook, /addEventListener\('resize'/);
const inset = read('../features/shell/useVisualViewportInset.ts');
assert.match(inset, /visualViewport/);
for (const event of ['resize', 'scroll']) assert.ok(inset.includes(`viewport.addEventListener('${event}'`), `visualViewport ${event}`);
assert.match(inset, /--kb-inset/);
// Los módulos del shell son puros respecto al store: cambiar de ancho no escribe nada.
for (const file of ['../features/shell/shellMode.ts', '../features/shell/useShellMode.ts', '../features/shell/useVisualViewportInset.ts']) {
  assert.ok(!/useSimulationStore|assistantSession/.test(read(file)), `${file} no toca el store ni la sesión`);
}

console.log('testShellMode: OK');
