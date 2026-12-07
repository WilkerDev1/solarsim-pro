// Guarda del puerto LlmClient (ADR 0008): cada SDK (@google/genai y @anthropic-ai/sdk) lo importa solo su adaptador de
// src/services/llm/, electron/ no los alcanza ni transitivamente (no pueden acabar en dist-electron/main.cjs), el puerto no
// reexporta sus tipos y los
// dobles de prueba no entran en código de producción.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const rel = (file: string) => path.relative(root, file).split(path.sep).join('/');
const SOURCE = /\.(?:ts|tsx|mts|cts|js|mjs)$/;
function walk(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name === 'dist-electron' || name.startsWith('.')) continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (SOURCE.test(name) && !name.endsWith('.d.ts')) out.push(full);
  }
  return out;
}
const IMPORT = /(?:^|[^\w.$])(?:import|export)\s+(?:type\s+)?(?:[^'"`;]*?\sfrom\s*)?['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)|require\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
function specifiers(file: string): string[] {
  const text = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"])\/\/.*$/gm, '$1');
  return [...text.matchAll(IMPORT)].map((m) => m[1] ?? m[2] ?? m[3]).filter(Boolean);
}
/** SDK de cada proveedor: su único importador y la versión exacta (sin rango). */
const SDKS = [
  { name: '@google/genai', version: '3.6.1', adapter: 'geminiAdapter.ts' },
  { name: '@anthropic-ai/sdk', version: '1.17.0', adapter: 'anthropicAdapter.ts' },
] as const;
const imports = (spec: string, sdk: string) => spec === sdk || spec.startsWith(`${sdk}/`);
/** Cualquier paquete de los dos proveedores, no solo el fijado (p. ej. @anthropic-ai/bedrock-sdk). */
const isSdk = (spec: string) => /^(?:@google\/(?:genai|generative-ai)|@anthropic-ai\/[^/]+)(?:\/|$)/.test(spec);
function resolveLocal(from: string, spec: string): string | undefined {
  const base = spec.startsWith('@/') ? path.join(root, 'src', spec.slice(2)) : spec.startsWith('.') ? path.resolve(path.dirname(from), spec) : undefined;
  if (!base) return undefined;
  const stem = base.replace(/\.(?:js|mjs|cjs)$/, '');
  for (const candidate of [base, `${stem}.ts`, `${stem}.tsx`, `${stem}.mts`, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts'), path.join(base, 'index.tsx')])
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  return undefined;
}

const LLM_DIR = 'src/services/llm/';
const files = ['src', 'shared', 'electron', 'scripts', 'server/src', 'mcp-remote/src', 'workers/share-viewer/src'].flatMap((d) => walk(path.join(root, d)));
assert(files.length > 100, 'the guard scans the repository');

// 1. Cada SDK lo importa solo su adaptador.
for (const sdk of SDKS) {
  const importers = files.filter((f) => specifiers(f).some((spec) => imports(spec, sdk.name))).map(rel);
  assert.deepEqual(importers, [`${LLM_DIR}${sdk.adapter}`], `only ${sdk.adapter} imports ${sdk.name}`);
}
assert.deepEqual(files.filter((f) => specifiers(f).some(isSdk)).map(rel).sort(), SDKS.map((sdk) => `${LLM_DIR}${sdk.adapter}`).sort(), 'no other package of either provider');
// Un adaptador no arrastra al otro: cada uno se carga bajo demanda con un solo SDK.
for (const { adapter } of SDKS) {
  const others = SDKS.filter((sdk) => sdk.adapter !== adapter).map((sdk) => `${LLM_DIR}${sdk.adapter}`);
  const reached = specifiers(path.join(root, LLM_DIR, adapter)).map((spec) => resolveLocal(path.join(root, LLM_DIR, adapter), spec)).filter((f): f is string => !!f).map(rel);
  assert.deepEqual(reached.filter((f) => others.includes(f)), [], `${adapter} does not import the other adapter`);
}

// 2. electron/ no alcanza el SDK, el adaptador ni nada del puerto, ni directa ni transitivamente.
for (const entry of ['electron/main.ts', 'electron/preload.ts']) {
  const seen = new Set<string>();
  const stack = [path.join(root, entry)];
  const trail = new Map<string, string>();
  while (stack.length) {
    const file = stack.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const spec of specifiers(file)) {
      assert(!isSdk(spec), `${entry} reaches ${spec} through ${rel(file)} (via ${trail.get(file) ?? entry})`);
      const next = resolveLocal(file, spec);
      if (next && !seen.has(next)) { trail.set(next, rel(file)); stack.push(next); }
    }
  }
  assert(seen.size > 1, `${entry}: import graph was walked`);
  // Desde F6 (sin electron/ai) el proceso principal no llama a ningún modelo: no alcanza nada de src/services/llm/.
  for (const file of seen) {
    const name = rel(file);
    assert(!name.startsWith(LLM_DIR), `${entry} reaches ${name} (via ${trail.get(file)}): las llamadas de IA viven en el renderer, no en electron/`);
  }
}

// 3. El puerto tiene tipos propios: nada del SDK se reexporta y los módulos sin SDK siguen sin él.
for (const file of files.filter((f) => rel(f).startsWith(LLM_DIR))) {
  const text = readFileSync(file, 'utf8');
  assert(!/export\s+(?:\*|\{[^}]*\}|type\s+\{[^}]*\})\s*from\s*['"]@(?:google|anthropic-ai)\//.test(text), `${rel(file)} re-exports SDK symbols`);
}
for (const name of ['types.ts', 'errors.ts', 'models.ts', 'structuredPolicy.ts', 'listModels.ts', 'adapterSupport.ts', 'transcription.ts']) assert(!specifiers(path.join(root, LLM_DIR, name)).some(isSdk), `${LLM_DIR}${name} must not import the SDK`);

// 4. Los dobles de prueba no entran en producción.
const support = files.filter((f) => !rel(f).startsWith('src/tests/') && specifiers(f).some((s) => /tests\/support\//.test(s) || /(?:^|\/)support\/(?:scriptedLlm|transportAsFetch)/.test(s)));
assert.deepEqual(support.map(rel), [], 'test doubles are imported only from src/tests');

// 5. Versión exacta de cada SDK en dependencias de producción.
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const lock = JSON.parse(readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
for (const { name, version } of SDKS) {
  assert.equal(pkg.dependencies?.[name], version, `${name}: exact version, no range`);
  assert.equal(pkg.devDependencies?.[name], undefined);
  assert.equal(lock.packages?.[`node_modules/${name}`]?.version, version, `${name}: package-lock matches`);
  assert.equal(lock.packages?.['']?.dependencies?.[name], version);
}

console.log('LlmClient boundary (each SDK only in its adapter, unreachable from electron/, own port types, exact versions) passed.');
