import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

/**
 * Guarda del ADR 0004: las reglas de edición de un proyecto viven en `src/domain/projectEdit.ts`
 * (`applyProjectEdit`) y mirar un proyecto nunca lo escribe. Pragmática, no exhaustiva:
 *  1. `withRecommendedPanels` (el autodimensionado de una edición) no existe fuera del módulo.
 *  2. `calculateRecommendedPanelCount` (la recomendación del motor) solo la llaman el motor y el dimensionado del dominio
 *     (`src/domain/sizing.ts`, desde la revisión de F2b): el módulo de edición, el borrador de IA y sus pantallas dimensionan
 *     con `recommendPanelCount` (con la base de dimensionado) y leen el rendimiento con `annualSpecificYieldKWhPerKWp`.
 *     No hay envoltorios que pasen la llamada tal cual (`draftPanelRecommendation` ya no existe).
 *  3. Ningún efecto (`useEffect`/`useLayoutEffect`) de `src/components/simulator` llama a los escritores del proyecto
 *     (`updateSpecs`, `updateRates`…): un efecto corre al mirar y mirar no escribe.
 *  4. Las porciones del store y las herramientas de agente no escriben `client`, `specs` ni `rates` directamente desde
 *     `updateActiveProject(...)`/`updateProjectById(...)`: lo hacen por `applyProjectEdit`/`applyDocumentClientEdit`.
 *     Quedan fuera, por no ser ediciones, la restauración de instantáneas (`restore: true`, deshacer/rehacer, historial,
 *     reconciliación con el servidor), la construcción de proyectos (nuevo, duplicado, importación, borrador de IA) y las
 *     escrituras que no tocan esos campos (estado, carpeta, enlace, personalización, anexos, diseño).
 *  5. La transacción (F2a2): `applyProjectEditPlan` (las reglas aplicadas a un lote) solo la llaman el módulo y la
 *     transacción (`projectEditTransaction.ts`), y `commitProjectEdits`, el escritor del store que usa `set()` directamente
 *     (revisión de F2, B7), solo escribe lo que devuelve `applyProjectEdits`.
 * No ve las reglas reescritas con otros nombres; el comportamiento lo cubren `testProjectEditSuite` (secciones ProjectEdit y ProjectEditTransaction).
 */
const root = process.cwd();
const SKIP_DIRS = new Set(['node_modules', 'dist', 'release', '.wrangler', 'tests']);
const MODULE = 'src/domain/projectEdit.ts';
const TRANSACTION = 'src/domain/projectEditTransaction.ts';
const STORE_WRITER = 'src/store/slices/projectSlice.ts';
const ENGINE = 'src/engine/solarEngine.ts';
/** Dimensionado del dominio (F2b): el único llamador de la recomendación del motor fuera del motor (revisión de F2, B7). */
const SIZING = 'src/domain/sizing.ts';
const WRITERS = /\b(?:updateSpecs|updateRates|updateClient|updateFinancials|updateRatesAndSpecs|updateMonthlyConsumption|updateAllMonthlyConsumption|setMonthlyConsumption|applySupplierPriceToProject|editActiveProject|commitProjectEdits)\b/;

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      if (!SKIP_DIRS.has(name)) walk(full, out);
    } else if (/\.(ts|tsx)$/.test(name) && !/\.d\.ts$/.test(name)) out.push(full);
  }
  return out;
}
const rel = (file: string) => path.relative(root, file).split(path.sep).join('/');
const stripComments = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/\/\/.*$/gm, '');

/** Cuerpos de las llamadas `useEffect(...)`/`useLayoutEffect(...)`: del paréntesis de apertura a su cierre. */
function effectBodies(source: string): string[] {
  const bodies: string[] = [];
  for (const match of source.matchAll(/\b(?:React\.)?use(?:Layout)?Effect\s*\(/g)) {
    let depth = 1;
    let i = match.index! + match[0].length;
    const start = i;
    for (; i < source.length && depth > 0; i++) {
      if (source[i] === '(') depth++;
      else if (source[i] === ')') depth--;
    }
    bodies.push(source.slice(start, i));
  }
  return bodies;
}

/** Cuerpo de las llamadas `name(...)`: del paréntesis de apertura a su cierre. */
function callBodies(source: string, name: string): string[] {
  const bodies: string[] = [];
  for (const match of source.matchAll(new RegExp(`\\b${name}\\s*\\(`, 'g'))) {
    let depth = 1;
    let i = match.index! + match[0].length;
    const start = i;
    for (; i < source.length && depth > 0; i++) {
      if (source[i] === '(') depth++;
      else if (source[i] === ')') depth--;
    }
    bodies.push(source.slice(start, i));
  }
  return bodies;
}
const WRITES_PROJECT_FIELD = /(?:^|[\s{,(])(?:client|specs|rates)\s*(?::|,|\})/;
const THROUGH_MODULE = /\b(?:applyProjectEdit|applyProjectEdits|applyDocumentClientEdit)\s*\(/;
const directWrite = (body: string) => !/\brestore\s*:\s*true\b/.test(body) && !THROUGH_MODULE.test(body) && WRITES_PROJECT_FIELD.test(body);

const files = walk(path.join(root, 'src')).map((file) => ({ file: rel(file), source: stripComments(readFileSync(file, 'utf8')) }));

const sizing: string[] = [];
const recommendation: string[] = [];
const wrappers: string[] = [];
const effects: string[] = [];
const direct: string[] = [];
const plans: string[] = [];
for (const { file, source } of files) {
  if (file !== MODULE && /\bwithRecommendedPanels\b/.test(source)) sizing.push(file);
  if (![ENGINE, SIZING].includes(file) && /\bcalculateRecommendedPanelCount\b/.test(source)) recommendation.push(file);
  if (/\bdraftPanelRecommendation\b/.test(source)) wrappers.push(file);
  if ((file.startsWith('src/store/slices/') || file.startsWith('src/features/agentTools/'))
    && ['updateActiveProject', 'updateProjectById'].some((name) => callBodies(source, name).some(directWrite))) direct.push(file);
  if (file.startsWith('src/components/simulator/') && effectBodies(source).some((body) => WRITERS.test(body))) effects.push(file);
  if (![MODULE, TRANSACTION].includes(file) && /\bapplyProjectEditPlan\s*\(/.test(source)) plans.push(file);
}

assert.deepEqual(sizing, [], `withRecommendedPanels solo vive en ${MODULE}:\n${sizing.join('\n')}`);
assert.deepEqual(recommendation, [], `calculateRecommendedPanelCount fuera del motor y de ${SIZING} (dimensiona con recommendPanelCount o lee el rendimiento con annualSpecificYieldKWhPerKWp):\n${recommendation.join('\n')}`);
assert.deepEqual(wrappers, [], `draftPanelRecommendation pasaba la recomendación del motor sin base de dimensionado; usa recommendPanelCount:\n${wrappers.join('\n')}`);
assert.deepEqual(effects, [], `Un efecto del simulador escribe en el proyecto (mirar no escribe; usa applyProjectEdit desde una acción del usuario):\n${effects.join('\n')}`);

assert.deepEqual(direct, [], `Escritura directa de client/specs/rates fuera de applyProjectEdit (usa el módulo; ADR 0004):\n${direct.join('\n')}`);
assert.deepEqual(plans, [], `applyProjectEditPlan fuera del módulo y de la transacción (usa applyProjectEdits o commitProjectEdits):\n${plans.join('\n')}`);

// Regla 5: commitProjectEdits escribe con set() directamente; lo que escribe tiene que salir de applyProjectEdits.
const storeWriter = files.find((file) => file.file === STORE_WRITER)?.source ?? '';
const commitStart = storeWriter.search(/\bcommitProjectEdits\s*:/);
assert.ok(commitStart >= 0, `${STORE_WRITER} debe definir commitProjectEdits (actualiza la guarda si se mueve)`);
const commitBody = storeWriter.slice(commitStart, storeWriter.indexOf('\n  },\n', commitStart));
assert.ok(/\bapplyProjectEdits\s*\(/.test(commitBody), 'commitProjectEdits aplica el lote con applyProjectEdits (reglas del módulo)');
assert.ok(!/\b(?:withTariffChange|reconcileWithCatalog|withRecommendedPanels|normalizeEquipmentEdit)\b/.test(commitBody), 'commitProjectEdits no repite reglas de edición');
assert.ok(files.some((file) => file.file === TRANSACTION), `${TRANSACTION} debe existir (actualiza la guarda si se mueve)`);

// La guarda detecta lo que dice detectar.
assert.equal(callBodies('x(updateActiveProject((p) => { return { client, customization }; }))', 'updateActiveProject').some(directWrite), true);
assert.equal(callBodies('updateProjectById(id, (p) => ({ specs: { ...p.specs } }))', 'updateProjectById').some(directWrite), true);
assert.equal(callBodies('updateActiveProject((p, s) => applyProjectEdit(p, { kind: "client", patch }, ctx))', 'updateActiveProject').some(directWrite), false);
assert.equal(callBodies('updateProjectById(id, () => ({ client: old }), { restore: true })', 'updateProjectById').some(directWrite), false);
assert.equal(callBodies('updateProjectById(id, (p) => ({ customization: { ...p.customization } }))', 'updateProjectById').some(directWrite), false);
assert.deepEqual(effectBodies('React.useEffect(() => { updateSpecs({}); }, [a]); useEffect(() => { (x)(); }, [])').map((body) => WRITERS.test(body)), [true, false]);
assert.ok(files.some((file) => file.file === MODULE), `${MODULE} debe existir (actualiza la guarda si se mueve)`);
assert.ok(files.some((file) => file.file === ENGINE), `${ENGINE} debe existir (actualiza la guarda si se mueve)`);
assert.ok(files.some((file) => file.file === SIZING), `${SIZING} debe existir (actualiza la guarda si se mueve)`);
// Desde F2b el módulo de edición dimensiona por el dominio, no llamando al motor directamente.
assert.ok(!/\bcalculateRecommendedPanelCount\b/.test(files.find((file) => file.file === MODULE)?.source ?? ''), `${MODULE} dimensiona con ${SIZING}`);
console.log('PASS: las reglas de edición de proyecto viven en domain/projectEdit y ningún efecto del simulador escribe.');
