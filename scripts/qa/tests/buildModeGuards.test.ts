// Compilación de producción lanzada con NODE_ENV=development (DEV=true, MODE='production'/'web'): ni el override del
// servidor del escritorio (`VITE_SOLARSIM_DESKTOP_API_ORIGIN`) ni las páginas de QA quedan activos ni en el bundle.
// Las compilaciones de desarrollo (`vite`) y `--mode qa` sí los aceptan, para que electron:dev, e2e y smokes apunten a un
// backend sintético. Dos niveles, sin red: `src/platform/runtime.ts` como biblioteca, para ejecutar sus decisiones, y la
// aplicación entera con `vite.config.ts`, para revisar cada archivo que se publicaría (también lo que solo usa la app).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'vite';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const OVERRIDE = 'http://localhost:18787';
/** Ganchos que `src/main.tsx` instala solo en desarrollo. */
const DEV_HOOKS = ['solarsimFeedbackQA', 'solarsimSessionQA'];

/** Ejecuta `run` con el entorno peligroso (`NODE_ENV=development` y el override definido) y una carpeta temporal. */
async function withDevEnvironment<T>(run: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(tmpdir(), 'solarsim-build-mode-'));
  const previous = { node: process.env.NODE_ENV, override: process.env.VITE_SOLARSIM_DESKTOP_API_ORIGIN };
  try {
    process.env.NODE_ENV = 'development';
    process.env.VITE_SOLARSIM_DESKTOP_API_ORIGIN = OVERRIDE;
    return await run(dir);
  } finally {
    if (previous.node === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = previous.node;
    if (previous.override === undefined) delete process.env.VITE_SOLARSIM_DESKTOP_API_ORIGIN; else process.env.VITE_SOLARSIM_DESKTOP_API_ORIGIN = previous.override;
    await rm(dir, { recursive: true, force: true });
  }
}

const compile = (mode: string): Promise<{ origin: string; qa: boolean; client?: string; bundle: string }> =>
  withDevEnvironment(async (dir) => {
    const entry = path.join(dir, 'entry.ts');
    await writeFile(entry, `import { desktopApiOrigin, qaFixturesAllowedInBuild, viteClientFlag } from ${JSON.stringify(path.join(repo, 'src/platform/runtime.ts'))};\nexport const result = { origin: desktopApiOrigin(), qa: qaFixturesAllowedInBuild(), client: viteClientFlag() };\n`);
    await build({
      configFile: false, root: dir, mode, logLevel: 'silent',
      build: { outDir: path.join(dir, 'out'), emptyOutDir: true, minify: 'esbuild', lib: { entry, formats: ['es'], fileName: 'bundle' } },
    });
    const file = path.join(dir, 'out', (await readdir(path.join(dir, 'out'))).find((name) => /^bundle\.m?js$/.test(name))!);
    const { result } = await import(pathToFileURL(file).href) as { result: { origin: string; qa: boolean; client?: string } };
    return { ...result, bundle: await readFile(file, 'utf8') };
  });

/** Compila la app entera con la configuración del repositorio y devuelve todo su JavaScript y HTML. */
const compileApp = (mode: string): Promise<{ name: string; text: string }[]> =>
  withDevEnvironment(async (dir) => {
    const outDir = path.join(dir, 'app');
    await build({ configFile: path.join(repo, 'vite.config.ts'), root: repo, mode, logLevel: 'silent', build: { outDir, emptyOutDir: true, reportCompressedSize: false } });
    const names = (await readdir(outDir, { recursive: true })).filter((name) => /\.(?:m?js|html)$/.test(name));
    return Promise.all(names.map(async (name) => ({ name, text: await readFile(path.join(outDir, name), 'utf8') })));
  });

const filesWith = (files: { name: string; text: string }[], needle: string) => files.filter((file) => file.text.includes(needle)).map((file) => file.name);

for (const mode of ['production', 'web']) {
  test(`NODE_ENV=development vite build --mode ${mode}: producción, sin override ni QA`, async () => {
    const out = await compile(mode);
    assert.equal(out.origin, 'https://solarsim.electsun.net');
    assert.equal(out.qa, false);
    assert.ok(!out.bundle.includes(OVERRIDE), 'la URL del override no queda en el bundle');
  });

  test(`NODE_ENV=development vite build --mode ${mode}: la app publicada no lleva el override ni los ganchos de desarrollo`, async () => {
    const files = await compileApp(mode);
    assert.ok(files.some((file) => /assets\/index-.*\.js$/.test(file.name)), 'se revisa el bundle principal');
    for (const needle of [OVERRIDE, ...DEV_HOOKS]) assert.deepEqual(filesWith(files, needle), [], `${needle} no queda en ningún archivo`);
  });
}

for (const mode of ['development', 'qa']) {
  test(`vite build --mode ${mode}: acepta el backend sintético`, async () => {
    const out = await compile(mode);
    assert.equal(out.origin, OVERRIDE);
    assert.equal(out.qa, true);
  });
}

test('vite build --mode development: la app sí lleva el override y los ganchos (control de que la búsqueda los detecta)', async () => {
  const files = await compileApp('development');
  for (const needle of [OVERRIDE, ...DEV_HOOKS]) assert.notDeepEqual(filesWith(files, needle), [], needle);
});
