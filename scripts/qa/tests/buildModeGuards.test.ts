// Compilación de producción lanzada con NODE_ENV=development (DEV=true, MODE='production'/'web'): ni el override del
// servidor del escritorio (`VITE_SOLARSIM_DESKTOP_API_ORIGIN`) ni las páginas de QA quedan activos ni en el bundle.
// Las compilaciones de desarrollo (`vite`) y `--mode qa` sí los aceptan, para que electron:dev, e2e y smokes apunten a un
// backend sintético. Compila de verdad `src/platform/runtime.ts` con Vite y minificado como `npm run build` (sin red).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'vite';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const OVERRIDE = 'http://localhost:18787';

async function compile(mode: string): Promise<{ origin: string; qa: boolean; bundle: string }> {
  const dir = await mkdtemp(path.join(tmpdir(), 'solarsim-build-mode-'));
  const previous = { node: process.env.NODE_ENV, override: process.env.VITE_SOLARSIM_DESKTOP_API_ORIGIN };
  try {
    const entry = path.join(dir, 'entry.ts');
    await writeFile(entry, `import { desktopApiOrigin, qaFixturesAllowedInBuild } from ${JSON.stringify(path.join(repo, 'src/platform/runtime.ts'))};\nexport const result = { origin: desktopApiOrigin(), qa: qaFixturesAllowedInBuild() };\n`);
    process.env.NODE_ENV = 'development';
    process.env.VITE_SOLARSIM_DESKTOP_API_ORIGIN = OVERRIDE;
    await build({
      configFile: false, root: dir, mode, logLevel: 'silent',
      build: { outDir: path.join(dir, 'out'), emptyOutDir: true, minify: 'esbuild', lib: { entry, formats: ['es'], fileName: 'bundle' } },
    });
    const file = path.join(dir, 'out', (await readdir(path.join(dir, 'out'))).find((name) => /^bundle\.m?js$/.test(name))!);
    const { result } = await import(pathToFileURL(file).href) as { result: { origin: string; qa: boolean } };
    return { ...result, bundle: await readFile(file, 'utf8') };
  } finally {
    if (previous.node === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = previous.node;
    if (previous.override === undefined) delete process.env.VITE_SOLARSIM_DESKTOP_API_ORIGIN; else process.env.VITE_SOLARSIM_DESKTOP_API_ORIGIN = previous.override;
    await rm(dir, { recursive: true, force: true });
  }
}

for (const mode of ['production', 'web']) {
  test(`NODE_ENV=development vite build --mode ${mode}: producción, sin override ni QA`, async () => {
    const out = await compile(mode);
    assert.equal(out.origin, 'https://solarsim.electsun.net');
    assert.equal(out.qa, false);
    assert.ok(!out.bundle.includes(OVERRIDE), 'la URL del override no queda en el bundle');
  });
}

for (const mode of ['development', 'qa']) {
  test(`vite build --mode ${mode}: acepta el backend sintético`, async () => {
    const out = await compile(mode);
    assert.equal(out.origin, OVERRIDE);
    assert.equal(out.qa, true);
  });
}
