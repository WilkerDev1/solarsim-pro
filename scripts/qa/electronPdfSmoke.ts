/**
 * Smoke nativo de la exportación PDF en Electron: lanza la app REAL (dist/ + dist-electron/ o un app.asar), pulsa el
 * botón «Descargar Propuesta PDF» sobre una propuesta sintética, captura la descarga y verifica el PDF con pdf-lib.
 *
 *   npm run build && npm run build:electron
 *   npx tsx scripts/qa/electronPdfSmoke.ts [--asar /ruta/app.asar] [--electron /ruta/electron] [--keep <dir>] [--use-display]
 *
 * Aislado: sin Wayland/DISPLAY (headless de Ozone; `--use-display` solo para `xvfb-run` en CI), sin bus D-Bus ni
 * portales, perfil y HOME temporales, red externa cancelada y sin diálogos del sistema. Nunca toca el escritorio ni
 * datos reales. Limpia el proceso y los temporales al terminar, también en error.
 */
import { spawn, execFileSync } from 'node:child_process';
import { copyFile, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BENCHMARK_PROJECT } from '../../src/engine/referenceCase';
import { proposalPdfFileName } from '../../src/components/pdf/export/exportProposalPdf';
import { DEFAULT_PDF_EXPECTATIONS, inspectPdf, pdfProblems } from './electronPdfSmokeInspect';

const require = createRequire(import.meta.url);
const policy = require('./electronPdfSmokePolicy.cjs') as typeof import('./electronPdfSmokePolicy.cjs');
const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../..');
const TIMEOUT_MS = 150_000;
/** Espacios, acentos y ñ deben llegar intactos al nombre del archivo descargado. */
const CLIENT_NAME = 'Ing. Peña Núñez Díaz';

const args = process.argv.slice(2);
const option = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const useDisplay = args.includes('--use-display');

function electronBinary(): string {
  const explicit = option('--electron') ?? process.env.ELECTRON_BIN;
  if (explicit) return path.resolve(explicit);
  return require('electron') as string;
}

/**
 * Estado persistido mínimo: la propuesta sintética del motor de referencia, activa y en la vista del documento, dentro
 * de una sesión ya configurada para que la puerta de acceso no aparezca. Electron fija el servidor en producción (otro
 * se archivaría y soltaría la sesión), así que la sesión es de producción pero sin token (expirada): la app abre sin
 * conexión y no hace ninguna petición (la red externa se cancela igual); nunca hay un bypass de la puerta.
 */
function syntheticSeed(): string {
  const stamp = '2026-11-30T12:00:00.000Z';
  const serverUrl = 'https://solarsim.electsun.net';
  const organizationId = 'qa-pdf-smoke-org';
  const scope = `${serverUrl}|${organizationId}`;
  const project = { ...structuredClone(BENCHMARK_PROJECT), id: 'qa-pdf-smoke', createdAt: stamp, updatedAt: stamp, lastModifiedAt: stamp, syncStatus: 'local', isDeleted: false, organizationId, syncServerUrl: serverUrl };
  project.client.name = CLIENT_NAME;
  const currentUser = { id: 'qa-pdf-smoke-user', name: 'QA PDF', email: 'qa@pdf-smoke.solarsim.invalid', role: 'ADMIN', organizationId };
  const state = {
    projects: [project], activeProjectId: project.id, activeView: 'pdf-preview', sidebarTheme: 'light',
    syncSettings: { serverUrl, authToken: null, currentUser, autoSyncEnabled: false, lastSyncTimestamp: null },
    workspaceScope: scope, organizationWorkspaces: {},
    accessBootstrap: { scope, status: 'done', completedAt: stamp, completedSteps: ['account', 'policy', 'company', 'folders', 'clients', 'projects', 'quotations', 'quotationLibrary', 'catalog', 'tariffs'] },
  };
  return JSON.stringify({ state, version: 0 });
}

const ms = (value: number | undefined) => (value === undefined ? 'n/d' : `${(value / 1000).toFixed(2)} s`);

async function main(): Promise<void> {
  const asar = option('--asar');
  const entry = asar ? path.join(path.resolve(asar), 'dist-electron', 'main.cjs') : path.join(repo, 'dist-electron', 'main.cjs');
  // Node no lee dentro de un asar: ahí solo se comprueba el archivo; Electron falla claro si falta el main.
  if (asar ? !existsSync(path.resolve(asar)) : !existsSync(entry)) throw new Error(`No existe ${asar ?? entry}: ejecuta «npm run build && npm run build:electron» antes.`);
  if (!asar && !existsSync(path.join(repo, 'dist', 'index.html'))) throw new Error('No existe dist/index.html: ejecuta «npm run build».');
  const resources = asar ? path.dirname(path.resolve(asar)) : path.join(repo, 'src', 'assets');

  const root = await mkdtemp(path.join(os.tmpdir(), 'solarsim-pdf-smoke-'));
  let child: ReturnType<typeof spawn> | undefined;
  try {
    const harness = path.join(root, 'harness');
    const outDir = path.join(root, 'out');
    for (const dir of ['harness', 'out', 'runtime', 'config', 'cache', 'data', 'home', 'profile']) await mkdir(path.join(root, dir), { recursive: true, mode: 0o700 });
    await writeFile(path.join(harness, 'package.json'), JSON.stringify({ name: 'solarsim-pdf-smoke', version: '0.0.0', main: 'main.cjs' }));
    await copyFile(path.join(here, 'electronPdfSmokeMain.cjs'), path.join(harness, 'main.cjs'));
    await copyFile(path.join(here, 'electronPdfSmokePolicy.cjs'), path.join(harness, 'electronPdfSmokePolicy.cjs'));
    await writeFile(path.join(root, 'seed.json'), syntheticSeed());

    const env = {
      ...policy.isolatedEnv(process.env, root, { useDisplay }),
      QA_APP_ENTRY: entry, QA_RESOURCES_DIR: resources, QA_OUT_DIR: outDir, QA_SEED_FILE: path.join(root, 'seed.json'), QA_TIMEOUT_MS: String(TIMEOUT_MS - 10_000),
    };
    const electron = electronBinary();
    const started = Date.now();
    child = spawn(electron, [harness, ...policy.chromiumArgs(path.join(root, 'profile'), { useDisplay })], { env, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    let log = '';
    child.stdout?.on('data', (chunk) => { log += chunk; });
    child.stderr?.on('data', (chunk) => { log += chunk; });
    const exit = await new Promise<{ code: number | null; signal: string | null }>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Electron no terminó en ${TIMEOUT_MS} ms`)), TIMEOUT_MS);
      child!.on('error', (error) => { clearTimeout(timer); reject(error); });
      child!.on('exit', (code, signal) => { clearTimeout(timer); resolve({ code, signal }); });
    });
    const wallMs = Date.now() - started;

    const raw = existsSync(path.join(outDir, 'result.json')) ? JSON.parse(await readFile(path.join(outDir, 'result.json'), 'utf8')) : undefined;
    if (!raw || exit.code !== 0 || !raw.ok) {
      console.error(raw ? JSON.stringify(raw, null, 2) : `Sin result.json (salida ${exit.code}/${exit.signal}).`);
      console.error(log.split('\n').filter((line) => !/^\s*$/.test(line)).slice(-30).join('\n'));
      throw new Error(`Electron falló: ${raw?.error ?? `salida ${exit.code}/${exit.signal}`}`);
    }

    const bytes = new Uint8Array(await readFile(raw.download.savePath));
    const inspection = await inspectPdf(bytes);
    const problems = pdfProblems(inspection, DEFAULT_PDF_EXPECTATIONS);
    if (inspection.pages !== raw.domPages) problems.push(`el PDF tiene ${inspection.pages} páginas y el documento muestra ${raw.domPages}`);
    if (raw.download.fileName !== proposalPdfFileName(CLIENT_NAME)) problems.push(`nombre de archivo inesperado: ${raw.download.fileName}`);
    if (raw.dialogCalls.length) problems.push(`diálogos del sistema: ${raw.dialogCalls.join(', ')}`);
    const marks = raw.marksMs as Record<string, number>;
    console.log(`Electron ${raw.electron} (Chromium ${raw.chrome}) · ${asar ? `asar ${asar}` : 'dist/ + dist-electron/'}`);
    console.log(`PDF «${raw.download.fileName}» (${raw.download.mimeType}): ${inspection.bytes} bytes · cabecera ${JSON.stringify(inspection.header.trim())}`);
    console.log(`Páginas: ${inspection.pages} (documento: ${raw.domPages}) · A4 vertical: ${inspection.a4Pages}/${inspection.pages} · imagen por página (bytes): ${inspection.imageBytesPerPage.join(', ')}`);
    console.log(`Tiempos: ventana ${ms(marks['window-created'])} · carga ${ms(marks['did-finish-load'])} · documento ${ms(marks['document-rendered'])} · botón listo ${ms(marks['button-ready'])} · pulsado ${ms(marks['button-clicked'])} · descarga iniciada ${ms(marks['download-started'])} · guardada ${ms(marks['download-done'])}`);
    console.log(`Generación del PDF (clic → descarga): ${ms(marks['download-started'] - marks['button-clicked'])} · total ${ms(wallMs)}`);
    console.log(`Red externa cancelada: ${raw.blockedRequests.length}${raw.blockedRequests.length ? ` (${[...new Set(raw.blockedRequests.map((u: string) => new URL(u).host))].join(', ')})` : ''} · errores de consola: ${raw.consoleErrors.length}`);
    const keep = option('--keep');
    if (keep) {
      await mkdir(keep, { recursive: true });
      await cp(raw.download.savePath, path.join(keep, raw.download.fileName));
      console.log(`PDF guardado en ${path.join(keep, raw.download.fileName)}`);
    }
    if (problems.length) throw new Error(`PDF inválido: ${problems.join('; ')}`);
    console.log('PASS: el botón «Descargar Propuesta PDF» genera en Electron real un PDF válido, sin diálogos ni red externa.');
  } finally {
    if (child?.pid && child.exitCode === null) {
      try {
        if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
        else process.kill(-child.pid, 'SIGKILL');
      } catch { /* ya terminó */ }
    }
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

main().catch((error) => { console.error(`FAIL: ${error instanceof Error ? error.message : String(error)}`); process.exitCode = 1; });
