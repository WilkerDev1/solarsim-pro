/**
 * Harness de Electron del smoke del PDF (lo lanza `electronPdfSmoke.ts`; no se ejecuta suelto). Carga el main REAL de la
 * app (`dist-electron/main.cjs`, del repo o de un app.asar), siembra una propuesta sintética antes de que arranque el
 * renderer, pulsa el botón «Descargar Propuesta PDF» y captura la descarga en un directorio temporal, sin diálogos.
 */
'use strict';
const { app, dialog, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { isAllowedRequestUrl } = require('./electronPdfSmokePolicy.cjs');

const env = (name) => {
  const value = process.env[name];
  if (!value) throw new Error(`Falta ${name}`);
  return value;
};
const entry = env('QA_APP_ENTRY');
const outDir = env('QA_OUT_DIR');
const seed = fs.readFileSync(env('QA_SEED_FILE'), 'utf8');
const timeoutMs = Number(process.env.QA_TIMEOUT_MS || 150_000);
const BUTTON = 'Descargar Propuesta PDF';
const STORAGE_KEY = 'solarsim-pro-storage';

// Producción de archivos: la app cree que está empaquetada (carga dist/index.html, no el servidor de desarrollo).
Object.defineProperty(app, 'isPackaged', { value: true });
Object.defineProperty(process, 'resourcesPath', { value: env('QA_RESOURCES_DIR') });
app.setPath('userData', path.join(outDir, 'user-data'));

const t0 = Date.now();
const marks = {};
const mark = (name) => { marks[name] = Date.now() - t0; };
const blocked = [];
const consoleErrors = [];
const dialogCalls = [];
let download;
let domPages;
let finished = false;

function finish(code, payload) {
  if (finished) return;
  finished = true;
  clearTimeout(timer);
  const result = { ...payload, ok: code === 0, electron: process.versions.electron, chrome: process.versions.chrome, marksMs: marks, blockedRequests: blocked, consoleErrors, dialogCalls };
  fs.writeFileSync(path.join(outDir, 'result.json'), JSON.stringify(result, null, 2));
  app.exit(code);
}
const fail = (message) => finish(1, { error: message, download });
const timer = setTimeout(() => fail(`Tiempo agotado (${timeoutMs} ms) en: ${Object.keys(marks).pop() ?? 'arranque'}`), timeoutMs);

// Ningún diálogo del sistema (portal de escritorio): cualquier intento es un fallo del smoke.
for (const method of ['showSaveDialog', 'showSaveDialogSync', 'showOpenDialog', 'showOpenDialogSync', 'showMessageBox', 'showMessageBoxSync', 'showErrorBox']) {
  dialog[method] = (...args) => { dialogCalls.push(method); fail(`Se intentó abrir un diálogo del sistema: ${method}`); return method.endsWith('Sync') ? undefined : Promise.resolve({ canceled: true, filePaths: [], response: 0 }); };
}

app.on('browser-window-created', (_event, window) => {
  const contents = window.webContents;
  mark('window-created');
  // La propuesta se siembra en localStorage antes de cualquier script de la página, una vez. La primera carga puede
  // empezar antes de que el depurador registre el script: en ese caso se recarga (abajo) y la siembra entra entonces.
  contents.debugger.attach('1.3');
  const script = `try{if(!sessionStorage.getItem('qa-seeded')){localStorage.setItem(${JSON.stringify(STORAGE_KEY)},${JSON.stringify(seed)});sessionStorage.setItem('qa-seeded','1')}}catch(e){}`;
  const seedReady = contents.debugger.sendCommand('Page.enable').then(() => contents.debugger.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source: script }));
  contents.on('console-message', (...args) => {
    const details = args[0] && typeof args[0].message === 'string' ? args[0] : { level: args[1], message: args[2] };
    const text = String(details.message);
    if (details.level === 'error' || details.level === 3) consoleErrors.push(text.slice(0, 300));
    if (text.includes('Error generating multi-page PDF')) fail(`La exportación cayó al plan B de impresión: ${text.slice(0, 300)}`);
  });
  contents.on('render-process-gone', (_e, details) => fail(`El renderer murió: ${details.reason}`));
  let reloaded = false;
  contents.on('did-finish-load', () => {
    void (async () => {
      await seedReady;
      if (!(await run(contents, `!!sessionStorage.getItem('qa-seeded')`))) {
        if (reloaded) throw new Error('No se pudo sembrar la propuesta sintética.');
        reloaded = true;
        contents.reload();
        return;
      }
      mark('did-finish-load');
      await drive(contents);
    })().catch((error) => fail(error.message));
  });
});

app.whenReady().then(() => {
  const ses = session.defaultSession;
  ses.webRequest.onBeforeRequest((details, callback) => {
    if (isAllowedRequestUrl(details.url)) return callback({});
    blocked.push(details.url.slice(0, 160));
    callback({ cancel: true });
  });
  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  ses.on('will-download', (_event, item) => {
    mark('download-started');
    const savePath = path.join(outDir, 'downloads', path.basename(item.getFilename() || 'propuesta.pdf'));
    fs.mkdirSync(path.dirname(savePath), { recursive: true });
    item.setSavePath(savePath);
    download = { fileName: item.getFilename(), mimeType: item.getMimeType(), savePath, state: 'progressing' };
    item.once('done', (_e, state) => {
      mark('download-done');
      download.state = state;
      download.reportedBytes = item.getReceivedBytes();
      if (state !== 'completed') return fail(`La descarga terminó en estado ${state}`);
      finish(0, { download, domPages });
    });
  });
});

const run = (contents, source) => contents.executeJavaScript(source, true);

async function waitFor(contents, label, source, ms = 40_000) {
  const start = Date.now();
  for (;;) {
    const value = await run(contents, source);
    if (value) return value;
    if (Date.now() - start > ms) {
      const page = await run(contents, `JSON.stringify({ view: JSON.parse(localStorage.getItem(${JSON.stringify(STORAGE_KEY)}) || '{}').state?.activeView, text: document.body.innerText.replace(/\\s+/g, ' ').slice(0, 300) })`).catch(() => 'sin acceso al renderer');
      throw new Error(`No apareció: ${label}. Pantalla: ${page}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
}

async function drive(contents) {
  const button = `[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(BUTTON)})`;
  // Como el usuario: de la propuesta activa al documento con la pestaña «Propuesta PDF» de la cabecera.
  const tab = `[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Propuesta PDF')`;
  await waitFor(contents, 'pestaña «Propuesta PDF»', `!!${tab}`);
  mark('app-ready');
  await run(contents, `${tab}.click()`);
  // El documento (vista pdf-preview) con sus páginas y el botón habilitado: la propuesta sintética está completa.
  await waitFor(contents, 'páginas del documento', `document.querySelectorAll('.pdf-page').length > 0`);
  mark('document-rendered');
  await waitFor(contents, `botón «${BUTTON}» habilitado`, `(() => { const b = ${button}; return !!b && !b.disabled; })()`);
  domPages = await run(contents, `document.querySelectorAll('.pdf-page').length`);
  mark('button-ready');
  // Pausa breve: imágenes y fuentes del documento asentadas antes de rasterizar.
  await new Promise((resolve) => setTimeout(resolve, 1500));
  await run(contents, `(() => { const b = ${button}; b.scrollIntoView(); b.click(); })()`);
  mark('button-clicked');
}

require(entry);
