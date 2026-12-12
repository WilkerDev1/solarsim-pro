// Prueba de extremo a extremo del staging web en Docker EFÍMERO (local y CI):
//   npx tsx infra/tests/webStagingLocal.ts
// Requiere las imágenes solarsim-api:qa-web, solarsim-web:qa y solarsim-web-tools:qa (o SOLARSIM_*_IMAGE).
//
// 1. Proyecto compose único `solarsim-web-qa-<uuid>` con infra/staging/docker-compose.staging.yml.
// 2. Secretos aleatorios en un directorio 0700 con archivo 0600, borrados al final; nunca se imprimen.
// 3. Puerto local libre en 127.0.0.1 para la web.
// 4. Arranque Solo Electsun: la CLI bootstrap de la imagen de la API crea la organización principal A y su ADMIN
//    (contraseña de la siembra por stdin, nunca en argv) y retiredOrganization.sql siembra la organización
//    retirada B en la base. Después, siembra sintética dos veces (idempotencia), smoke completo desde el host, smoke
//    de solo lectura desde el contenedor tools por la red interna y check-ports.sh.
// 5. En finally: `down -v` SOLO de ese proyecto efímero (nunca otro) y borrado de los secretos.
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const composeFile = path.join(root, 'infra/staging/docker-compose.staging.yml');
const images = {
  SOLARSIM_API_IMAGE: process.env.SOLARSIM_API_IMAGE || 'solarsim-api:qa-web',
  SOLARSIM_WEB_IMAGE: process.env.SOLARSIM_WEB_IMAGE || 'solarsim-web:qa',
  SOLARSIM_TOOLS_IMAGE: process.env.SOLARSIM_TOOLS_IMAGE || 'solarsim-web-tools:qa',
};
const clientVersion = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).version as string;
const project = `solarsim-web-qa-${randomUUID()}`;
const EPHEMERAL_PROJECT = /^solarsim-web-qa-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => (typeof address === 'object' && address ? resolve(address.port) : reject(new Error('sin puerto'))));
    });
  });

function run(command: string, args: string[], options: { env?: NodeJS.ProcessEnv; timeout?: number; input?: string; capture?: boolean } = {}) {
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: [options.input === undefined ? 'inherit' : 'pipe', options.capture ? 'pipe' : 'inherit', 'inherit'],
    input: options.input,
    encoding: 'utf8',
    env: options.env ?? process.env,
    timeout: options.timeout ?? 300_000,
  });
  if (result.status !== 0) {
    // Lo capturado son respuestas JSON de las CLI (nunca contraseñas): se muestran para diagnosticar.
    if (options.capture && result.stdout) console.error(String(result.stdout).slice(0, 2000));
    throw new Error(`${command} ${args.slice(0, 6).join(' ')}… salió con ${result.status ?? result.signal}`);
  }
  return options.capture ? String(result.stdout) : '';
}

let secretsDir = '';
let envFile = '';
let started = false;
let cleaned = false;
const compose = (...args: string[]) => ['compose', '-p', project, '--env-file', envFile, '-f', composeFile, ...args];

function cleanup(failed: boolean) {
  if (cleaned) return;
  cleaned = true;
  if (started) {
    if (!EPHEMERAL_PROJECT.test(project)) throw new Error(`Proyecto no efímero (${project}): no se baja`);
    if (failed) {
      console.log('\n--- Diagnóstico: estado y registros del proyecto efímero ---');
      spawnSync('docker', compose('ps', '-a'), { cwd: root, stdio: 'inherit' });
      spawnSync('docker', compose('logs', '--no-color', '--tail', '120'), { cwd: root, stdio: 'inherit' });
    }
    // Solo este proyecto: sus contenedores, su red y su volumen de base efímero.
    spawnSync('docker', compose('--profile', 'seed', '--profile', 'tunnel', 'down', '-v', '--remove-orphans', '--timeout', '5'), { cwd: root, stdio: 'inherit' });
  }
  if (secretsDir) rmSync(secretsDir, { recursive: true, force: true });
}

for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.on(signal, () => {
    cleanup(true);
    process.exit(130);
  });

let failed = true;
try {
  for (const image of Object.values(images)) execFileSync('docker', ['image', 'inspect', '--format', '{{.Id}}', image], { stdio: 'ignore' });

  secretsDir = mkdtempSync(path.join(tmpdir(), 'solarsim-web-qa-'));
  chmodSync(secretsDir, 0o700);
  envFile = path.join(secretsDir, 'staging.env');
  const port = await freePort();
  const seedPassword = randomBytes(18).toString('hex');
  writeFileSync(
    envFile,
    [
      `STAGING_DB_PASSWORD=${randomBytes(24).toString('hex')}`,
      `STAGING_JWT_SECRET=${randomBytes(48).toString('hex')}`,
      `STAGING_SEED_PASSWORD=${seedPassword}`,
      `SOLARSIM_WEB_PORT=${port}`,
      ...Object.entries(images).map(([key, value]) => `${key}=${value}`),
      '',
    ].join('\n'),
    { mode: 0o600 },
  );
  if ((statSync(envFile).mode & 0o077) !== 0 || (statSync(secretsDir).mode & 0o077) !== 0) throw new Error('Los secretos efímeros deben ser 0700/0600');
  console.log(`Staging web efímero: proyecto ${project}, web en 127.0.0.1:${port}`);

  started = true;
  run('docker', compose('up', '-d', '--wait', '--wait-timeout', '180'));

  // La contraseña de la siembra entra por stdin (`docker exec -i`; `compose exec -T` no lo reenvía): nunca en argv ni
  // en el entorno.
  const apiContainer = run('docker', compose('ps', '-q', 'solarsim-api-staging'), { capture: true }).trim();
  if (!/^[0-9a-f]{12,64}$/.test(apiContainer)) throw new Error('sin contenedor de la API');
  console.log('\n== Arranque: organización principal A y su ADMIN (CLI bootstrap) ==');
  const bootstrap = JSON.parse(
    run(
      'docker',
      [
        'exec', '-i', apiContainer,
        'node', 'dist/server/src/cli/bootstrap.js',
        '--org-name', 'Organización Sintética A', '--org-id', 'org-staging-a',
        '--admin-name', 'Admin Sintética A', '--admin-email', 'admin@org-a.staging.invalid',
        '--admin-password-stdin',
      ],
      { input: seedPassword, capture: true },
    ),
  ) as { organizationId: string; temporaryPassword: string | null };
  if (bootstrap.organizationId !== 'org-staging-a' || bootstrap.temporaryPassword !== null) throw new Error('bootstrap inesperado');

  console.log('\n== Organización retirada B (SQL) ==');
  // Solo el hash bcrypt sale del contenedor de la API; la contraseña entra por stdin.
  const passwordHash = run(
    'docker',
    ['exec', '-i', apiContainer, 'node', '--input-type=module', '-e',
      "import b from 'bcryptjs'; let p=''; for await (const c of process.stdin) p+=c; console.log(await b.hash(p, 12));"],
    { input: seedPassword, capture: true },
  ).trim();
  if (!/^\$2[aby]\$12\$[./A-Za-z0-9]{53}$/.test(passwordHash)) throw new Error('hash bcrypt inesperado');
  run(
    'docker',
    compose('exec', '-T', 'solarsim-db-staging', 'psql', '-v', 'ON_ERROR_STOP=1', '-v', `password_hash=${passwordHash}`,
      '-U', 'solarsim_staging', '-d', 'solarsim_staging', '-q', '-f', '-'),
    { input: readFileSync(path.join(root, 'infra/staging/seed/retiredOrganization.sql'), 'utf8') },
  );

  console.log('\n== Siembra sintética (1.ª pasada) ==');
  run('docker', compose('--profile', 'seed', 'run', '--rm', '--no-deps', 'tools'));
  console.log('\n== Siembra sintética (2.ª pasada: idempotente) ==');
  run('docker', compose('--profile', 'seed', 'run', '--rm', '--no-deps', 'tools'));

  console.log('\n== Smoke completo desde el host ==');
  run(process.execPath, [path.join(root, 'infra/tests/webStagingSmoke.mjs'), '--base', `http://127.0.0.1:${port}`], {
    env: { ...process.env, STAGING_SEED_PASSWORD: seedPassword, SOLARSIM_CLIENT_VERSION: clientVersion },
  });

  console.log('\n== Smoke de solo lectura desde el contenedor tools (red interna) ==');
  run('docker', compose('--profile', 'seed', 'run', '--rm', '--no-deps', 'tools', 'webStagingSmoke.mjs', '--base', 'http://solarsim-web-staging:8080', '--read-only'));

  console.log('\n== Aislamiento de puertos y privilegios ==');
  run('sh', [path.join(root, 'infra/staging/check-ports.sh'), project]);

  failed = false;
  console.log('\nStaging web efímero: TODO OK.');
} catch (error) {
  console.error(`\nStaging web efímero FALLÓ: ${error instanceof Error ? error.message : String(error)}`);
} finally {
  cleanup(failed);
  process.exitCode = failed ? 1 : 0;
}
