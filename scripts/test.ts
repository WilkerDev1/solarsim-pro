import { readdirSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import { parseShard, selectShard } from './testShards';

// Usage: `npm test` runs every suite; `npm test -- Tariff Sync` runs matching suites; `npm test -- --shard=1/3` runs a shard.
const root = process.cwd();
const parsed = parseShard(process.argv.slice(2));
const filters = parsed.filters.map((f) => f.toLowerCase());
const list = (dir: string, rx: RegExp) => readdirSync(path.join(root, dir)).filter((f) => rx.test(f)).sort().map((f) => `${dir}/${f}`);
const suites = [...list('src/tests', /^test.*\.ts$/), ...list('electron/updater/tests', /\.test\.ts$/), ...list('electron/mcp/tests', /\.test\.ts$/)];
const matching = filters.length ? suites.filter((s) => filters.some((f) => s.toLowerCase().includes(f))) : suites;
if (!matching.length) { console.error(`No suite matches: ${filters.join(', ')}`); process.exit(1); }
const selected = parsed.shard ? selectShard(matching, parsed.shard) : matching;
if (!selected.length) { console.log(`Shard ${parsed.shard?.index}/${parsed.shard?.total}: no suites.`); process.exit(0); }

const concurrency = Math.max(1, Math.min(Number(process.env.TEST_CONCURRENCY) || availableParallelism(), 8, selected.length));
const runSuite = (suite: string) => new Promise<{ suite: string; code: number; out: string }>((resolve) => {
  const child = spawn(process.execPath, ['--import', 'tsx', '--import', path.join(root, 'scripts/testEnvironment.ts'), suite], {
    cwd: root, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  const timer = setTimeout(() => { child.kill('SIGKILL'); out += '\n[TIMEOUT 60s]'; }, 60000);
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  child.on('close', (code) => { clearTimeout(timer); resolve({ suite, code: code ?? 1, out }); });
  child.on('error', (err) => { clearTimeout(timer); resolve({ suite, code: 1, out: out + '\n' + err.message }); });
});

let next = 0, failed = 0, passed = 0;
const failures: { suite: string; code: number; out: string }[] = [];
const worker = async () => {
  while (next < selected.length) {
    const suite = selected[next++];
    const res = await runSuite(suite);
    if (res.code === 0) { passed++; }
    else { failed++; failures.push(res); console.error(`\nFAIL ${res.suite} (exit ${res.code}):\n${res.out}`); }
  }
};
await Promise.all(Array.from({ length: concurrency }, worker));
if (failed) { console.error(`\n${failed}/${selected.length} suites failed.`); process.exit(1); }
console.log(`\n${passed} suites passed (parallel x${concurrency}).`);
