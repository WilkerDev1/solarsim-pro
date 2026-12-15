/**
 * SolarSim Pro — sondeo de lectura previo al despliegue entre cliente de escritorio, Sync API y Worker:
 * 1. salud de la API y PostgreSQL; 2. rechazo del acceso anónimo a rutas protegidas; 3. salud del Worker y protección de
 * /api/share; 4. política autenticada (opcional, con token de staging).
 * Exit 1 ante fallos, incompatibilidades o cobertura pendiente: este sondeo no acredita un despliegue, siempre informa los
 * contratos autenticados y de escritura omitidos, que se verifican en el ensayo aislado de staging.
 */
import { CLIENT_IDENTITY_HEADER, CLIENT_IDENTITY_VALUE } from '../../src/services/clientIdentity';

type Category = 'API_HEALTH' | 'API_ROUTES' | 'WORKER' | 'STAGING_AUTH' | 'SUMMARY';
type Status = 'PASS' | 'FAIL' | 'WARN';
export interface CompatibilityCheckResult { name: string; category: Category; status: Status; message: string; details?: Record<string, unknown> }
export interface CompatibilityRunnerOptions { apiUrl: string; workerUrl: string; authToken?: string; silent?: boolean }

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));
const probe = (url: string, init: RequestInit = {}) => fetch(url, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(6000), ...init });
const JSON_ACCEPT = { Accept: 'application/json' };
const RULE = '================================================================';

// Rutas que el cliente y el Worker necesitan (obligatorias: un 404 es un fallo).
const PROTECTED_ROUTES: readonly [path: string, method: 'GET' | 'POST', requiredFor: string][] = [
  ['/api/organization/features', 'GET', 'Confirmación de política de simulación en el cliente antes de publicar'],
  ['/api/auth/share-authorization', 'POST', 'Autorización e introspección de tokens desde el Cloudflare Worker'],
  ['/api/organization/profile', 'GET', 'Perfil de organización compartido con CAS (Company Center)'],
  ['/api/auth/switch-organization', 'POST', 'Cambio de organización multi-tenant (Company Center)'],
  ['/api/organizations', 'GET', 'Listado de organizaciones a las que pertenece el usuario'],
];

/** Clasifica la respuesta anónima de una ruta protegida. Un 401/403 prueba el rechazo, no que el handler exista. */
function anonymousRouteResult(status: number, requiredFor: string): [Status, string] {
  if (status === 404) return ['FAIL', `404 Not Found — La ruta no existe en el backend. Requerida para: ${requiredFor}.`];
  if (status === 426) return ['WARN', `HTTP 426: la API exige una versión de cliente mayor que ${CLIENT_IDENTITY_VALUE}; no se pudo comprobar el rechazo anónimo.`];
  if (status === 401) return ['PASS', `Acceso anónimo rechazado (HTTP 401). Existencia y esquema del handler no comprobados. Contrato pendiente: ${requiredFor}.`];
  if (status >= 200 && status < 300) return ['FAIL', `VULNERABILIDAD / PROTECCIÓN INVÁLIDA: Respondió HTTP ${status} sin token de autorización.`];
  if (status === 403) return ['PASS', `Acceso anónimo restringido (HTTP 403). Existencia y esquema del handler no comprobados. Contrato pendiente: ${requiredFor}.`];
  return ['WARN', `Respuesta inesperada al probar acceso anónimo: HTTP ${status}.`];
}

export async function runCompatibilityChecks(options: CompatibilityRunnerOptions): Promise<{ success: boolean; results: CompatibilityCheckResult[] }> {
  const { apiUrl, workerUrl, authToken, silent = false } = options;
  const results: CompatibilityCheckResult[] = [];
  const log = (...msg: unknown[]) => { if (!silent) console.log(...msg); };
  const add = (name: string, category: Category, status: Status, message: string, details?: Record<string, unknown>) =>
    results.push({ name, category, status, message, ...(details ? { details } : {}) });

  log(RULE);
  log('🔍 SolarSim Pro — Verificación Ejecutable de Compatibilidad');
  log(`📡 API Target:    ${apiUrl}`);
  log(`⚡ Worker Target: ${workerUrl}`);
  if (authToken) log('🔑 Token de staging provisto: [PRESENTE - PROTEGIDO]');
  log(`${RULE}\n`);

  // 1. Salud de la API y de la base de datos.
  let apiHealthy = false;
  let apiVersion = 'desconocida';
  try {
    const res = await probe(`${apiUrl}/api/health`, { headers: JSON_ACCEPT });
    const data = res.ok ? await res.json().catch(() => null) : null;
    if (!res.ok) add('API Health HTTP Status', 'API_HEALTH', 'FAIL', `HTTP ${res.status}: El endpoint /api/health no respondió 200 OK.`);
    else if (!data || typeof data !== 'object') add('API Health JSON', 'API_HEALTH', 'FAIL', 'La respuesta de /api/health no es un objeto JSON válido.');
    else if (data.status !== 'ok') add('API Health Status Field', 'API_HEALTH', 'FAIL', `El estado reportado no es "ok": ${JSON.stringify(data)}`);
    else if (data.database !== 'connected') add('API Database Connectivity', 'API_HEALTH', 'FAIL', `La base de datos PostgreSQL no está conectada: status="${data.database}".`);
    else {
      apiVersion = typeof data.version === 'string' ? data.version : 'desconocida';
      const is220 = apiVersion === '2.2.0';
      apiHealthy = true;
      add('API Health & Database', 'API_HEALTH', is220 ? 'FAIL' : 'PASS', is220
        ? `Versión reportada es 2.2.0 antigua (incompatible con PR #1 / PR #2 y publicación web). Servicio: ${data.service}`
        : `Versión reportada: ${apiVersion} | DB: conectada | Servicio: ${data.service}`, data);
    }
  } catch (err) {
    add('API Reachability', 'API_HEALTH', 'FAIL', `No se pudo conectar a la API: ${errorText(err)}`);
  }

  // 2. Rutas protegidas: el middleware de autenticación puede rechazar incluso rutas inexistentes.
  if (apiHealthy || apiVersion === '2.2.0') {
    for (const [path, method, requiredFor] of PROTECTED_ROUTES) {
      const name = `Ruta API: ${method} ${path}`;
      try {
        const res = await probe(`${apiUrl}${path}`, {
          method, body: method !== 'GET' ? '{}' : undefined,
          headers: { 'Content-Type': 'application/json', [CLIENT_IDENTITY_HEADER]: CLIENT_IDENTITY_VALUE },
        });
        add(name, 'API_ROUTES', ...anonymousRouteResult(res.status, requiredFor));
      } catch (err) {
        add(name, 'API_ROUTES', 'FAIL', `Error al probar ruta: ${errorText(err)}`);
      }
    }
  }

  // 3. Salud y contratos del Worker.
  let workerHealthy = false;
  try {
    const res = await probe(`${workerUrl}/api/health`, { headers: JSON_ACCEPT });
    const data = res.ok ? await res.json().catch(() => null) : null;
    if (!res.ok) add('Worker Health Endpoint', 'WORKER', 'FAIL', `HTTP ${res.status}: El Worker no respondió 200 OK en /api/health.`);
    else if (!data || data.status !== 'ok') add('Worker Health Payload', 'WORKER', 'FAIL', `Respuesta anómala del Worker: ${JSON.stringify(data)}`);
    else {
      workerHealthy = true;
      add('Worker Health', 'WORKER', 'PASS', `Worker en línea: ${data.service || 'SolarSim Pro Share Viewer'} | Timestamp: ${data.timestamp || 'N/A'}`, data);
    }
  } catch (err) {
    add('Worker Reachability', 'WORKER', 'FAIL', `No se pudo conectar al Worker: ${errorText(err)}`);
  }

  if (workerHealthy) {
    // POST /api/share exige Bearer (401). Un 400 es la revisión anterior, que validaba la carga antes que la autorización.
    try {
      const res = await probe(`${workerUrl}/api/share`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      const contract = 'Worker Share Authorization Contract';
      if (res.status === 401) add(contract, 'WORKER', 'PASS', 'POST /api/share exige autorización Bearer correctamente (HTTP 401).');
      else if (res.status === 400) add(contract, 'WORKER', 'WARN', 'POST /api/share respondió HTTP 400 ("Project data is required"). Versión anterior del Worker sin autorización previa a la validación de carga.');
      else if (res.status === 404) add('Worker Share Route', 'WORKER', 'FAIL', 'POST /api/share devolvió 404 Not Found. Ruta no encontrada en el Worker.');
      else add(contract, 'WORKER', 'WARN', `POST /api/share respondió con HTTP ${res.status} ante solicitud anónima.`);
    } catch (err) {
      add('Worker Share Contract', 'WORKER', 'FAIL', `Error al verificar POST /api/share: ${errorText(err)}`);
    }
    // Plantilla de propuesta vencida o inexistente.
    try {
      const res = await probe(`${workerUrl}/p/test-fallback-non-existent-id`);
      const fallback = 'Worker Proposal Fallback Template';
      if (res.status !== 404) add(fallback, 'WORKER', 'WARN', `Respondió HTTP ${res.status} en lugar de 404 para ID inexistente.`);
      else {
        const html = await res.text();
        const hasTemplate = html.includes('Propuesta Vencida') || html.includes('SolarSim Pro');
        add(fallback, 'WORKER', hasTemplate ? 'PASS' : 'WARN', hasTemplate
          ? 'Plantilla de propuesta vencida/no disponible renderizada correctamente (HTTP 404).'
          : 'HTTP 404 recibido pero no contiene la plantilla estándar.');
      }
    } catch (err) {
      add('Worker Proposal Fallback', 'WORKER', 'FAIL', `Error al probar fallback de propuesta: ${errorText(err)}`);
    }
  }

  // 4. Política autenticada de staging (solo con token).
  if (authToken && apiHealthy) {
    try {
      const res = await probe(`${apiUrl}/api/organization/features`, { headers: { Authorization: `Bearer ${authToken}`, [CLIENT_IDENTITY_HEADER]: CLIENT_IDENTITY_VALUE } });
      const policy = res.ok ? await res.json().catch(() => null) : null;
      if (!res.ok) add('Staging Feature Policy Query', 'STAGING_AUTH', 'FAIL', `Error al consultar política con token: HTTP ${res.status}.`);
      else if (policy && typeof policy.organizationId === 'string' && Number.isSafeInteger(policy.version) && typeof policy.settings?.selfConsumptionProjection === 'boolean')
        add('Staging Feature Policy Schema', 'STAGING_AUTH', 'PASS', `Política de funciones válida confirmada: org=${policy.organizationId}, version=${policy.version}, projection=${policy.settings.selfConsumptionProjection}.`, policy);
      else add('Staging Feature Policy Schema', 'STAGING_AUTH', 'FAIL', `El esquema de la política de funciones devuelta es inválido: ${JSON.stringify(policy)}`);
    } catch (err) {
      add('Staging Feature Policy Query', 'STAGING_AUTH', 'FAIL', `Error en consulta autenticada: ${errorText(err)}`);
    }
  }

  add('Authenticated Contract Coverage', 'SUMMARY', 'WARN', authToken
    ? 'Cobertura parcial: se consulta la política autenticada, pero faltan contratos de perfil, organizaciones, cambio de organización, roles, CAS y publicación real con KV. Ejecutar el ensayo aislado antes de desplegar.'
    : 'Cobertura parcial: sin token no se comprueban existencia ni esquemas de handlers autenticados, roles, CAS o publicación real con KV. Los rechazos 401/403 no demuestran compatibilidad funcional.', {
    authenticatedPolicyChecked: results.some((result) => result.name === 'Staging Feature Policy Schema' && result.status === 'PASS'),
    endToEndChecked: false,
  });

  // 5. Resumen.
  log('\n--- RESULTADOS DETALLADOS ---');
  for (const r of results) log(`${r.status === 'PASS' ? '✅' : r.status === 'WARN' ? '⚠️ ' : '❌'} [${r.category}] ${r.name}: ${r.message}`);
  const failures = results.filter((r) => r.status === 'FAIL');
  const warnings = results.filter((r) => r.status === 'WARN');
  log(`\n${RULE}`);
  log('📊 RESUMEN DE COMPATIBILIDAD');
  log(`Total comprobaciones: ${results.length} | Aprobadas: ${results.filter((r) => r.status === 'PASS').length} | Advertencias: ${warnings.length} | Fallos: ${failures.length}`);
  const failed = (path: string) => failures.some((r) => r.name.includes(path));
  if (failures.length) {
    log('\n🚨 INCOMPATIBILIDADES O FALLOS DETECTADOS:');
    if (failed('/api/organization/features')) {
      log(' • CLIENTE: GET /api/organization/features no está disponible en la API actual.');
      log('   Causa directa del error: "No se pudo confirmar la configuración de simulación del servidor."');
    }
    if (failed('/api/auth/share-authorization')) {
      log(' • WORKER: POST /api/auth/share-authorization no está disponible en la API actual.');
      log('   El Cloudflare Worker no puede autenticar la publicación y respondería con HTTP 503.');
    }
    log('\n❌ ESTADO: INCOMPATIBLE. Se requiere actualizar y coordinar los servicios.');
  } else if (warnings.length) log('\n⚠️  ESTADO: COBERTURA PARCIAL O ADVERTENCIAS. No acredita compatibilidad completa para producción.');
  else log('\n✅ ESTADO: COMPROBACIONES EJECUTADAS APROBADAS.');
  log(`${RULE}\n`);
  return { success: !failures.length && !warnings.length, results };
}

// Ejecución directa: --local, --api <url>, --worker <url>, --token <token> (o API_URL, WORKER_URL, QA_AUTH_TOKEN).
if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const local = args.includes('--local');
  const arg = (flag: string) => { const at = args.indexOf(flag); return at !== -1 && at + 1 < args.length ? args[at + 1] : undefined; };
  const apiUrl = (arg('--api') || process.env.API_URL || (local ? 'http://127.0.0.1:3000' : 'https://solarsim.electsun.net')).replace(/\/+$/, '');
  const workerUrl = (arg('--worker') || process.env.WORKER_URL || (local ? 'http://127.0.0.1:8788' : 'https://propuesta.electsun.net')).replace(/\/+$/, '');
  runCompatibilityChecks({ apiUrl, workerUrl, authToken: arg('--token') || process.env.QA_AUTH_TOKEN })
    .then(({ success }) => process.exit(success ? 0 : 1))
    .catch((err) => { console.error('Error fatal al ejecutar comprobador de compatibilidad:', err); process.exit(1); });
}
