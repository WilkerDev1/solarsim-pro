// Suite consolidada «Undo». Cada sección es una suite original (su nombre) con todas sus comprobaciones; el kit
// restaura store, fetch y localStorage entre secciones.
import { isolateStore, section, suite } from './support/testKitB';
import assert from 'node:assert/strict';
import { DEFAULT_FEATURE_SETTINGS, featureScope } from '../../shared/applicationFeatures';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { undoAssistantActivity } from '../features/agentTools/appAssistant/handlers';
import { resetAssistantToolPorts, setAssistantToolPorts } from '../features/agentTools/appAssistant/ports';
import { resetScanDrafts, scanChatFileWithLlm, type ScanSummary } from '../features/agentTools/appAssistant/scanner';
import { executeAssistantToolset } from '../features/agentTools/appAssistant/toolset';
import { fingerprint, matchesFingerprint, pickFields } from '../features/agentTools/nativeTools';
import { executeAgentTool } from '../features/agentTools/registry';
import { registerChatFile } from '../features/assistant/chatFiles';
import { assistantOwner } from '../features/assistant/tools';
import { SyncService, type EquipmentPushOutcome, type SyncPushOutcome } from '../services/syncService';
import { DEFAULT_SIMULATION_SETTINGS } from '../store/defaultSimulationSettings';
import { DEFAULT_AGENT_POLICY } from '../store/slices/agentSlice';
import { EMPTY_UNDO_HISTORY, MAX_UNDO_ENTRIES, MAX_UNDO_JOURNALS, UNDO_COALESCE_WINDOW_MS, UNDO_SECTIONS, activateJournal, dropJournal, recordUndo, redoStep, renameJournal, undoAvailability, undoStep, type UndoHistory } from '../store/undo/projectUndoJournal';
import { useSimulationStore } from '../store/useSimulationStore';
import type { ProjectSimulation, UserProfile } from '../types';
import type { EquipmentSupplierPrice, SolarEquipmentItem } from '../types/equipment';
import { ScriptedLlm } from './support/scriptedLlm';

const done = suite('Undo');
isolateStore(useSimulationStore);

// F2a1: diario de deshacer por propuesta. Primero las funciones puras (reloj inyectado: `now` explícito), luego el store.
// Ctrl+Z y rehacer son LIFO dentro de la propuesta activa y nunca cruzan propuestas.
await section('ProjectUndoJournal', async () => {
  const base = (id: string): ProjectSimulation => ({ ...structuredClone(BENCHMARK_PROJECT), id, syncStatus: 'local_only' });
  const withCoverage = (p: ProjectSimulation, value: number): ProjectSimulation => ({ ...p, rates: { ...p.rates, targetCoveragePct: value } });
  const withName = (p: ProjectSimulation, name: string): ProjectSimulation => ({ ...p, client: { ...p.client, name } });
  const edit = { source: 'user' as const, coalesceKey: 'edit' };
  // ── 1. Funciones puras ─────────────────────────────────────────────────────────────────────────────────────────────────────
  {
    assert.deepEqual([...UNDO_SECTIONS], ['client', 'specs', 'rates', 'financials', 'monthlyConsumption', 'consumptionEstimate', 'customization', 'status'],
      'las mismas secciones que restaura hoy restoreProjectContent');
    const a = base('a');
    let h: UndoHistory = activateJournal(EMPTY_UNDO_HISTORY, a);
    assert.equal(h.activeId, 'a');
    assert.deepEqual(undoAvailability(h, 'a'), { canUndo: false, canRedo: false }, 'activar siembra la base sin pasos');
    assert.equal(activateJournal(h, a), h, 'reactivar la propuesta activa no cambia nada');
    assert.equal(recordUndo(h, a, { ...edit, now: 0 }), h, 'un estado idéntico a la base no es un paso');
    // Coalescencia explícita: misma clave y fuente dentro de la ventana (deslizante, como el debounce) = un paso.
    const a80 = withCoverage(a, 80);
    h = recordUndo(h, a80, { ...edit, now: 1000 });
    h = recordUndo(h, withCoverage(a, 75), { ...edit, now: 1000 + UNDO_COALESCE_WINDOW_MS });
    const a70 = withCoverage(a, 70);
    h = recordUndo(h, a70, { ...edit, now: 1000 + 2 * UNDO_COALESCE_WINDOW_MS });
    let journal = h.journals.a;
    assert.equal(journal.undo.length, 1, 'una ráfaga del dock es un paso, aunque dure más que la ventana');
    assert.deepEqual(journal.undo[0].paths.map((p) => p.path), ['rates']);
    assert.equal((journal.undo[0].paths[0].before as ProjectSimulation['rates']).targetCoveragePct, a.rates.targetCoveragePct);
    assert.equal((journal.undo[0].paths[0].after as ProjectSimulation['rates']).targetCoveragePct, 70);
    assert.equal(journal.undo[0].projectId, 'a');
    assert.equal(journal.undo[0].source, 'user');
    // Pasada la ventana, otro paso. Sin clave (p. ej. un commit del agente) nunca se agrupa.
    const later = 1000 + 3 * UNDO_COALESCE_WINDOW_MS + 1;
    h = recordUndo(h, withName(a70, 'Nombre 1'), { ...edit, now: later });
    h = recordUndo(h, withName(a70, 'Nombre 2'), { source: 'assistant', turnId: 't1', now: later + 1 });
    h = recordUndo(h, withName(a70, 'Nombre 3'), { source: 'assistant', turnId: 't1', now: later + 2 });
    assert.equal(h.journals.a.undo.length, 4, 'sin coalesceKey cada registro es su propio paso');
    assert.equal(h.journals.a.undo[3].turnId, 't1');
    // Otra fuente con la misma clave tampoco se agrupa.
    h = recordUndo(h, withName(a70, 'Nombre 4'), { source: 'dock', coalesceKey: 'edit', now: later + 3 });
    assert.equal(h.journals.a.undo.length, 5);
    // Editar y volver al valor dentro de la ventana no deja paso vacío.
    let g = activateJournal(EMPTY_UNDO_HISTORY, a);
    g = recordUndo(g, a80, { ...edit, now: 0 });
    g = recordUndo(g, a, { ...edit, now: 10 });
    assert.equal(g.journals.a.undo.length, 0, 'ida y vuelta en la ventana = sin paso');
    // LIFO: deshacer y rehacer devuelven la instantánea completa de las secciones.
    let step = undoStep(h, 'a')!;
    assert.equal((step.snapshot.client as ProjectSimulation['client']).name, 'Nombre 3');
    h = step.history;
    assert.deepEqual(undoAvailability(h, 'a'), { canUndo: true, canRedo: true });
    step = redoStep(h, 'a')!;
    assert.equal((step.snapshot.client as ProjectSimulation['client']).name, 'Nombre 4');
    h = step.history;
    // Deshacer todo vuelve a la base exacta.
    for (let i = 0; i < 5; i += 1) h = undoStep(h, 'a')!.history;
    assert.equal(undoStep(h, 'a'), null, 'no se deshace más allá de la base');
    assert.deepEqual(h.journals.a.head.rates, JSON.parse(JSON.stringify(a.rates)));
    assert.equal(h.journals.a.head.client.name, a.client.name);
    // Un paso nuevo tras deshacer vacía rehacer y no se agrupa con el paso deshecho.
    h = recordUndo(h, a80, { ...edit, now: later + 4 });
    assert.equal(h.journals.a.redo.length, 0);
    assert.equal(h.journals.a.undo.length, 1);
    // Nunca cruza propuestas: otra propuesta activa tiene su propio diario.
    const b = base('b');
    let x = activateJournal(EMPTY_UNDO_HISTORY, a);
    x = recordUndo(x, a80, { ...edit, now: 0 });
    x = activateJournal(x, b);
    assert.equal(x.activeId, 'b');
    assert.deepEqual(undoAvailability(x, 'b'), { canUndo: false, canRedo: false });
    assert.equal(undoStep(x, 'b'), null);
    assert.equal(x.journals.a.undo.length, 1, 'el diario de A se conserva');
    // Volver a A con el mismo contenido recupera su historial; si A cambió mientras estaba cerrada, se siembra de nuevo.
    assert.equal(activateJournal(x, a80).journals.a.undo.length, 1, 'volver a A conserva su historial');
    const reseeded = activateJournal(x, withCoverage(a, 50));
    assert.equal(reseeded.journals.a.undo.length, 0, 'A cambió fuera de su diario (sincronización, agente): base nueva');
    assert.equal(reseeded.journals.a.head.rates.targetCoveragePct, 50);
    // Un registro sobre una propuesta que no es la del diario activo siembra su base, nunca hereda.
    const y = recordUndo(x, withCoverage(a, 60), { ...edit, now: 5000 });
    assert.equal(y.activeId, 'a');
    assert.equal(y.journals.a.undo.length, 0, 'sin activar antes, el estado recibido es la base');
    assert.equal(dropJournal(x, 'a').journals.a, undefined, 'cerrar el diario lo olvida');
    assert.equal(dropJournal(x, 'zzz'), x);
    // Límites de memoria: 49 pasos por propuesta (como las 50 instantáneas de antes con la base) y 10 diarios.
    let big = activateJournal(EMPTY_UNDO_HISTORY, a);
    for (let i = 0; i < MAX_UNDO_ENTRIES + 5; i += 1) big = recordUndo(big, withCoverage(a, i), { source: 'user', now: i });
    assert.equal(MAX_UNDO_ENTRIES, 49);
    assert.equal(big.journals.a.undo.length, MAX_UNDO_ENTRIES);
    assert.equal(MAX_UNDO_JOURNALS, 10);
    let many = EMPTY_UNDO_HISTORY;
    for (let i = 0; i < MAX_UNDO_JOURNALS + 3; i += 1) many = activateJournal(many, base(`p${i}`));
    assert.equal(Object.keys(many.journals).length, MAX_UNDO_JOURNALS, 'los diarios menos recientes se olvidan');
    assert.equal(many.journals.p0, undefined);
    assert.ok(many.journals[`p${MAX_UNDO_JOURNALS + 2}`], 'el activo nunca se olvida');
    // Deshacer sobre el contenido ACTUAL: solo vuelven las rutas del paso; lo que cambió fuera del diario se conserva.
    let r = activateJournal(EMPTY_UNDO_HISTORY, a);
    r = recordUndo(r, withName(a, 'Manual'), { ...edit, now: 0 });
    const remote = withCoverage(withName(a, 'Manual'), 33); // un pull que no pasa por el diario
    const back = undoStep(r, 'a', remote)!;
    assert.equal((back.snapshot.client as ProjectSimulation['client']).name, a.client.name);
    assert.equal(back.snapshot.rates.targetCoveragePct, 33, 'el cambio remoto en otra sección no se deshace');
    assert.equal(back.history.journals.a.head.rates.targetCoveragePct, 33, 'la base absorbe el contenido actual');
    const forward = redoStep(back.history, 'a', { ...remote, client: back.snapshot.client })!;
    assert.equal((forward.snapshot.client as ProjectSimulation['client']).name, 'Manual');
    assert.equal(forward.snapshot.rates.targetCoveragePct, 33);
    // Cambio de id (fork del servidor): el diario se traslada al id nuevo con sus pasos.
    let f = activateJournal(EMPTY_UNDO_HISTORY, a);
    f = recordUndo(f, a80, { ...edit, now: 0 });
    f = activateJournal(f, b);
    f = activateJournal(f, a80);
    const moved = renameJournal(f, 'a', 'a2');
    assert.equal(moved.journals.a, undefined);
    assert.equal(moved.activeId, 'a2');
    assert.equal(moved.journals.a2.projectId, 'a2');
    assert.deepEqual(moved.journals.a2.undo.map((entry) => entry.projectId), ['a2']);
    assert.deepEqual(moved.order, ['b', 'a2']);
    assert.equal(renameJournal(f, 'zzz', 'q'), f);
    assert.equal(renameJournal(f, 'a', 'a'), f);
    assert.deepEqual(undoAvailability(moved, 'a2'), { canUndo: true, canRedo: false });
  }
  // ── 1b. Rutas de campo de la transacción (F2a2): al agrupar, el primer antes y el último después ──────────────────────────
  {
    const a = base('fields');
    const dock = { source: 'dock' as const, coalesceKey: 'edit' };
    let h: UndoHistory = activateJournal(EMPTY_UNDO_HISTORY, a);
    const coverage = (before: number, after: number) => ({ path: 'rates.targetCoveragePct', before, after, derived: false });
    const original = a.rates.targetCoveragePct;
    h = recordUndo(h, withCoverage(a, 80), { ...dock, fields: [coverage(original, 80), { path: 'specs.panels[0].count', before: 38, after: 30, derived: true }], now: 0 });
    h = recordUndo(h, withCoverage(a, 81), { ...dock, fields: [coverage(80, 81), { path: 'specs.panels[0].count', before: 30, after: 31, derived: true }], now: 100 });
    let entry = h.journals.fields.undo[0];
    assert.equal(h.journals.fields.undo.length, 1);
    assert.deepEqual(entry.fields, [coverage(original, 81), { path: 'specs.panels[0].count', before: 38, after: 31, derived: true }], 'una ruta por paso: el primer antes, el último después');
    // Una ruta que vuelve a su valor inicial dentro de la ráfaga sale del paso; un registro sin rutas (camino antiguo) no las borra.
    h = recordUndo(h, withCoverage(a, 82), { ...dock, fields: [coverage(81, 82), { path: 'specs.panels[0].count', before: 31, after: 38, derived: true }], now: 200 });
    entry = h.journals.fields.undo[0];
    assert.deepEqual(entry.fields?.map((f) => f.path), ['rates.targetCoveragePct']);
    h = recordUndo(h, withName(withCoverage(a, 82), 'Otro'), { ...dock, now: 300 });
    assert.deepEqual(h.journals.fields.undo[0].fields?.map((f) => f.path), ['rates.targetCoveragePct']);
    // Las ediciones de siempre (sin transacción) no traen rutas de campo.
    const plain = recordUndo(activateJournal(EMPTY_UNDO_HISTORY, a), withCoverage(a, 50), { ...edit, now: 0 });
    assert.equal(plain.journals.fields.undo[0].fields, undefined);
  }
  // ── 2. Store: crear, duplicar y volver a la propuesta ─────────────────────────────────────────────────────────────────────
  const store = useSimulationStore;
  const s = () => store.getState();
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const settle = () => wait(UNDO_COALESCE_WINDOW_MS + 150);
  const original = base('journal-a');
  const coverageOf = (id: string) => s().projects.find((p) => p.id === id)!.rates.targetCoveragePct;
  const nameOf = (id: string) => s().projects.find((p) => p.id === id)!.client.name;
  const noop = () => {};
  async function openWithHistory() {
    store.setState({ workspaceScope: 'local', projects: [structuredClone(original)], activeProjectId: '', activeView: 'simulator', sessionGeneration: 0,
      undoHistory: EMPTY_UNDO_HISTORY, canUndo: false, canRedo: false, triggerAutoSync: noop,
      syncSettings: { ...s().syncSettings, currentUser: null, authToken: null, autoSyncEnabled: false } });
    s().setActiveProject(original.id, 'simulator');
    assert.equal(s().canUndo, false);
    s().updateRates({ targetCoveragePct: 80 });
    assert.equal(s().canUndo, true, 'el primer cambio tras abrir ya se puede deshacer');
    await settle();
    s().updateRates({ targetCoveragePct: 70 });
    await settle();
    assert.equal(s().undoHistory.journals[original.id].undo.length, 2);
  }
  { // Crear: la nueva empieza con su base y Ctrl+Z no escribe en ella.
    await openWithHistory();
    s().createNewProject({ name: 'Nueva del diario' });
    const created = s().getActiveProject();
    assert.equal(s().canUndo, false, 'Ctrl+Z deshabilitado en la propuesta recién creada');
    assert.equal(s().canRedo, false);
    const before = structuredClone(created);
    const projectsBefore = s().projects;
    s().undo();
    assert.equal(s().projects, projectsBefore, 'deshacer no escribe ninguna propuesta');
    assert.deepEqual(s().getActiveProject(), before);
    // El primer cambio en la nueva sí se deshace, y vuelve a SU base.
    s().updateClient({ name: 'Renombrada' });
    assert.equal(s().canUndo, true);
    s().undo();
    assert.equal(nameOf(created.id), 'Nueva del diario');
    assert.equal(coverageOf(created.id), before.rates.targetCoveragePct);
    // Volver a A: su historial sigue ahí (decisión de F2a1) y deshacer solo toca A.
    s().setActiveProject(original.id, 'simulator');
    assert.equal(s().canUndo, true, 'A conserva su historial al volver a ella');
    s().undo();
    assert.equal(coverageOf(original.id), 80);
    assert.equal(nameOf(created.id), 'Nueva del diario', 'la nueva no se toca');
  }
  { // Duplicar: la copia activa empieza limpia; con activate:false el diario activo sigue siendo el del original.
    await openWithHistory();
    const copyId = s().duplicateProject(original.id)!;
    assert.equal(s().canUndo, false);
    s().undo();
    assert.equal(nameOf(copyId), `${BENCHMARK_PROJECT.client.name} (Copia)`);
    assert.equal(coverageOf(copyId), 70);
    await openWithHistory();
    const silent = s().duplicateProject(original.id, { activate: false })!;
    assert.equal(s().activeProjectId, original.id);
    assert.equal(s().canUndo, true);
    s().undo();
    assert.equal(coverageOf(original.id), 80, 'sin activar la copia, Ctrl+Z sigue en el original');
    assert.equal(coverageOf(silent), 70);
  }
  { // Cambiar la activa por fuera de setActiveProject (p. ej. un setState directo) tampoco cruza.
    await openWithHistory();
    const other = base('journal-other');
    store.setState({ projects: [...s().projects, structuredClone(other)], activeProjectId: other.id });
    assert.equal(s().canUndo, true, 'sin activar, el indicador aún es el de A');
    s().activateUndoJournal(s().getActiveProject()); // lo que hace «Actualizar» en la vista del PDF tras su setState
    assert.equal(s().canUndo, false, 'activar el diario de la nueva activa corrige los indicadores');
    store.setState({ activeProjectId: original.id });
    s().activateUndoJournal(s().getActiveProject());
    assert.equal(s().canUndo, true, 'A conserva su historial');
    store.setState({ activeProjectId: other.id });
    s().undo();
    assert.equal(coverageOf(other.id), BENCHMARK_PROJECT.rates.targetCoveragePct, 'la otra no recibe el contenido de A');
    assert.equal(coverageOf(original.id), 70, 'y A no se toca');
    assert.equal(s().canUndo, false, 'los indicadores pasan a la propuesta activa');
  }
  { // Una sección que valía `undefined` (sin personalización) vuelve a `undefined` al deshacer.
    await openWithHistory();
    assert.equal(s().getActiveProject().customization, undefined);
    s().updateClient({ contactPerson: 'Ing. Espejo' }); // el espejo del contacto crea la personalización
    assert.equal(s().getActiveProject().customization?.contactName, 'Ing. Espejo');
    s().undo();
    assert.equal(s().getActiveProject().customization, undefined, 'deshacer restaura también las secciones que no existían');
    assert.equal(s().getActiveProject().client.contactPerson, BENCHMARK_PROJECT.client.contactPerson);
  }
  { // Papelera: mover a la papelera olvida su diario; restaurar la vuelve a sembrar.
    await openWithHistory();
    s().moveToTrash(original.id);
    assert.equal(s().undoHistory.journals[original.id], undefined);
    s().restoreProject(original.id);
    assert.equal(s().activeProjectId, original.id);
    assert.equal(s().canUndo, false, 'restaurar no recupera pasos anteriores a la papelera');
  }
  { // Importar sobrescribiendo la propuesta abierta descarta su diario: Ctrl+Z no revierte la importación.
    await openWithHistory();
    const target = s().getActiveProject();
    const incoming = withCoverage(withName(structuredClone(target), 'Importado'), 99);
    store.setState({ pendingImportConflict: { incomingProject: incoming, conflictingProject: target, reason: 'mismo id' } });
    s().resolveImportConflict('overwrite');
    assert.equal(s().activeProjectId, original.id);
    assert.equal(s().canUndo, false, 'sobrescribir descarta el diario');
    s().undo();
    assert.equal(nameOf(original.id), 'Importado');
    assert.equal(coverageOf(original.id), 99, 'la importación no se revierte');
  }
  { // Un cambio remoto en otra sección de la propuesta abierta sobrevive al Ctrl+Z del usuario.
    await openWithHistory();
    s().updateClient({ name: 'Manual' });
    store.setState({ projects: s().projects.map((p) => (p.id === original.id ? withCoverage(p, 33) : p)) });
    s().undo();
    assert.equal(nameOf(original.id), BENCHMARK_PROJECT.client.name, 'el paso del usuario se deshace');
    assert.equal(coverageOf(original.id), 33, 'el cambio remoto no se pierde');
    s().redo();
    assert.equal(nameOf(original.id), 'Manual');
    assert.equal(coverageOf(original.id), 33);
  }
  { // El servidor bifurca la propuesta abierta (fork con id nuevo): Ctrl+Z sigue funcionando en ella.
    const serverUrl = 'https://undo-fork.invalid';
    const user = { id: 'undo-fork-user', name: 'Sintético', email: 'test@example.invalid', role: 'EDITOR' as const, organizationId: 'undo-fork-org' };
    const originals = { pull: SyncService.pullProjects, push: SyncService.pushProjects };
    SyncService.pullProjects = async () => ({ success: true, projects: [], deletedIds: [], serverTimestamp: '2026-11-27T00:00:00Z' });
    SyncService.pushProjects = async (_url, _token, items) => ({ success: true, results: items.map((item) => {
      const forked = { ...structuredClone(item), id: 'journal-forked', version: 1, baseVersion: 1, syncStatus: 'synced' as const };
      return { id: forked.id, originalId: item.id, status: 'forked' as const, version: 1, project: forked };
    }) });
    try {
      s().setSyncSettings({ serverUrl, authToken: 'synthetic-token', currentUser: user, autoSyncEnabled: false });
      store.setState({ projects: [structuredClone(original)].map((p) => ({ ...p, organizationId: user.organizationId, syncServerUrl: serverUrl, baseVersion: 1, version: 1, syncStatus: 'pending' })),
        isSyncing: false, projectDeletionQueue: [], syncFoldersWithServer: async () => ({ success: true, message: '' }), syncEquipmentWithServer: async () => ({ success: true, message: '' }),
        syncOrganizationCompanyProfile: async () => undefined, syncPriceObservations: async () => undefined } as never);
      // Cambiar de sesión vacía los diarios: se vuelve a abrir la propuesta y se edita.
      s().setActiveProject(original.id, 'simulator');
      s().updateRates({ targetCoveragePct: 80 });
      await settle();
      s().updateRates({ targetCoveragePct: 70 });
      assert.equal(s().canUndo, true);
      await s().syncProjectsWithServer(true);
      assert.equal(s().activeProjectId, 'journal-forked');
      assert.equal(s().undoHistory.journals[original.id], undefined, 'el diario no queda con el id viejo');
      assert.equal(s().canUndo, true, 'la propuesta bifurcada conserva su Ctrl+Z');
      s().undo();
      assert.equal(coverageOf('journal-forked'), 80);
    } finally {
      SyncService.pullProjects = originals.pull; SyncService.pushProjects = originals.push;
    }
  }
});

// Regresión determinista (P1 + P3a): Deshacer un cambio del asistente DESPUÉS de sincronizar.
// PostgreSQL JSONB reordena las claves de los objetos (longitud, luego bytes) y el ACK del push o el pull sustituyen el
// objeto local por el del servidor: mismos valores, otro orden. La huella del deshacer (`fingerprint`) era `JSON.stringify`
// directo y dejaba de coincidir: «El catálogo cambió después» o «La propuesta cambió después» sin cambio real.
// Aquí: huella canónica (claves ordenadas), compatibilidad con huellas persistidas antes del arreglo y, sobre todo, que
// los cambios REALES posteriores siguen bloqueando el deshacer. Transporte sintético: nada sale a la red.
await section('UndoFingerprintSync', async () => {
  const store = useSimulationStore;
  const s = () => store.getState();
  const SERVER = 'https://undo-sync.invalid';
  const ORG = 'org-undo-sync';
  const user: UserProfile = { id: 'u-undo-sync', name: 'QA', email: 'qa@example.invalid', role: 'EDITOR', organizationId: ORG };
  /** Copia como la devuelve PostgreSQL JSONB: claves de cada objeto por longitud y luego por bytes; `undefined` desaparece. */
  function jsonbClone<T>(value: T): T {
    const order = (a: string, b: string) => a.length - b.length || Buffer.compare(Buffer.from(a), Buffer.from(b));
    const visit = (current: unknown): unknown => {
      if (Array.isArray(current)) return current.map((entry) => (entry === undefined ? null : visit(entry)));
      if (current && typeof current === 'object') {
        const record = current as Record<string, unknown>;
        return Object.fromEntries(Object.keys(record).filter((key) => record[key] !== undefined).sort(order).map((key) => [key, visit(record[key])]));
      }
      return current;
    };
    return visit(value) as T;
  }
  // ── 1. Unitaria: `fingerprint` canónica y `matchesFingerprint` ─────────────────────────────────────────────────────────
  {
    assert.equal(fingerprint({ b: 1, a: { d: 1, c: 2 } }), fingerprint({ a: { c: 2, d: 1 }, b: 1 }), 'el orden de claves no cuenta (tampoco anidado)');
    assert.notEqual(fingerprint([1, 2]), fingerprint([2, 1]), 'el orden de los arreglos sí cuenta');
    assert.equal(fingerprint({ a: undefined }), fingerprint({}), 'undefined es como ausente');
    assert.notEqual(fingerprint({ a: null }), fingerprint({}), 'null no es ausente');
    assert.equal(fingerprint(undefined), 'null');
    assert.equal(fingerprint({ B: 1, a: 1 }), '{"B":1,"a":1}', 'orden por punto de código, no localeCompare');
    const offer = { supplierName: 'Proveedor QA', priceUSD: 96.5, stockStatus: 'in_stock', id: 'sp-1', updatedAt: '2026-12-05T00:00:00.000Z' };
    const state = [['eq-1', { supplierPrices: [offer], displayName: 'QA-P580' }]];
    const synced = jsonbClone(state);
    assert.notEqual(JSON.stringify(synced), JSON.stringify(state), 'el clon JSONB de verdad reordena');
    assert.equal(fingerprint(synced), fingerprint(state));
    // Huella heredada (JSON.stringify sin ordenar, como se guardaba antes de este arreglo).
    const legacy = JSON.stringify(state);
    assert.equal(matchesFingerprint(legacy, synced), true, 'una huella heredada coincide con su versión JSONB');
    assert.equal(matchesFingerprint(fingerprint(state), synced), true);
    assert.equal(matchesFingerprint(legacy, jsonbClone([['eq-1', { supplierPrices: [{ ...offer, priceUSD: 97 }], displayName: 'QA-P580' }]])), false, 'un valor real distinto no coincide');
    assert.equal(matchesFingerprint('{no es json', synced), false, 'una huella ilegible nunca coincide');
    assert.equal(matchesFingerprint('', {}), false);
  }
  // ── Transporte sintético del catálogo: guarda como JSONB y responde en orden JSONB ───────────────────────────────────────
  const equipmentRows = new Map<string, SolarEquipmentItem>();
  const equipmentPushes: string[][] = [];
  const originals = {
    pullEquipment: SyncService.pullEquipment, pushEquipmentBatch: SyncService.pushEquipmentBatch, deleteEquipment: SyncService.deleteEquipment,
    pullProjects: SyncService.pullProjects, pushProjects: SyncService.pushProjects, getProject: SyncService.getProject,
  };
  SyncService.pullEquipment = async () => ({ success: true, items: [...equipmentRows.values()].map((item) => jsonbClone(item)), deletedIds: [] });
  SyncService.pushEquipmentBatch = async (_url, _token, items) => {
    equipmentPushes.push(items.map((item) => item.id));
    const results: EquipmentPushOutcome[] = items.map((item) => {
      const prior = equipmentRows.get(item.id);
      if (prior && prior.version !== item.baseVersion) return { id: item.id, status: 'conflict', reason: 'version_conflict', serverVersion: prior.version, serverItem: jsonbClone(prior) };
      const version = (prior?.version ?? 0) + 1;
      const { syncServerUrl: _url2, baseVersion: _base, ...content } = structuredClone(item);
      const saved = jsonbClone({ ...content, version } as SolarEquipmentItem);
      equipmentRows.set(item.id, saved);
      return { id: item.id, status: prior ? 'updated' : 'created', version, item: jsonbClone(saved) };
    });
    return { success: true, count: results.length, results };
  };
  SyncService.deleteEquipment = async (_url, _token, id) => equipmentRows.delete(id) || true;
  const WECO = 'Batería WeCo 16K0-LV (16.06kWh)';
  const OLD_OFFER: EquipmentSupplierPrice = { id: 'sp-old', supplierName: 'Otro Proveedor', priceUSD: 1400, stockStatus: 'in_stock', updatedAt: '2026-11-01T00:00:00.000Z' };
  const seedCatalog = (): SolarEquipmentItem[] => [
    { id: 'bat-weco', type: 'battery', brand: 'WeCo', displayName: WECO, modelSeries: '16K0-LV', capacityKWh: 16.06, supplierPrices: [structuredClone(OLD_OFFER)], organizationId: ORG, syncServerUrl: SERVER, version: 3, baseVersion: 3 },
  ] as unknown as SolarEquipmentItem[];
  const baseProject = (): ProjectSimulation => ({
    ...structuredClone(BENCHMARK_PROJECT), id: 'p-undo-sync', status: 'Draft', organizationId: ORG, syncServerUrl: SERVER, version: 3, baseVersion: 3, syncStatus: 'synced',
  } as ProjectSimulation);
  function reset() {
    const catalog = seedCatalog();
    equipmentRows.clear();
    for (const item of catalog) {
      const { syncServerUrl: _url, baseVersion: _base, ...content } = structuredClone(item);
      equipmentRows.set(item.id, jsonbClone(content as SolarEquipmentItem));
    }
    equipmentPushes.length = 0;
    store.setState({
      appAssistantEnabled: true, workspaceScope: featureScope(SERVER, ORG),
      projects: [baseProject()], activeProjectId: '', activeView: 'dashboard',
      equipmentCatalog: catalog, equipmentChanges: {}, equipmentDeletionQueue: [], deletedEquipmentIds: [], equipmentConflicts: {}, sessionGeneration: 0,
      defaultSimulationSettings: DEFAULT_SIMULATION_SETTINGS, localFeatureSettings: { ...DEFAULT_FEATURE_SETTINGS },
      agentPolicy: DEFAULT_AGENT_POLICY, agentActivity: [], pendingAgentActions: [], undoHistory: EMPTY_UNDO_HISTORY, canUndo: false, canRedo: false,
      genericPrices: {}, pricePending: { observations: [], voids: [] },
      projectDeletionQueue: [], projectConflicts: {}, activeConflict: null, snapshotsByProject: {}, isSyncing: false, projectSyncCursor: null,
      folderChanges: {}, folderDeletionQueue: [],
      syncSettings: { ...s().syncSettings, serverUrl: SERVER, currentUser: user, authToken: 'synthetic-token', autoSyncEnabled: false },
    });
    resetScanDrafts();
  }
  let seq = 0;
  const run = (name: string, args: Record<string, unknown>) =>
    executeAssistantToolset({ name, args }, { source: 'app-assistant', owner: assistantOwner(), turnId: 'turn-undo-sync', callId: `c${seq++}` });
  const item = (id: string) => s().equipmentCatalog.find((e) => e.id === id && !(s().deletedEquipmentIds ?? []).includes(e.id));
  const offersOf = (id: string) => (item(id)?.supplierPrices ?? []).map((o) => [o.supplierName, o.priceUSD, o.stockStatus ?? null]);
  const syncCatalog = async () => {
    const result = await s().syncEquipmentWithServer();
    assert.equal(result.success, true, result.message);
  };
  /** Edición local de un equipo con las rutas del catálogo (como el editor de ofertas). */
  const editItem = (id: string, patch: (item: SolarEquipmentItem) => Partial<SolarEquipmentItem>): void => { s().updateEquipmentItem(id, patch(item(id)!)); };
  // ── 2. P1: `apply_scan_draft` (crear + actualizar) → confirmar → sync real (ACK y pull JSONB) → deshacer ─────────────────
  const llm = new ScriptedLlm();
  setAssistantToolPorts({
    scanDocument: ({ file, kind, supplierName, signal }) => scanChatFileWithLlm({ client: llm, file, kind, supplierName, signal }),
  });
  const pdf = registerChatFile('lista-qa-sync.pdf', new TextEncoder().encode('%PDF-1.4 sintético').buffer as ArrayBuffer);
  const priceList = () => ({
    detectedSupplierName: 'Proveedor QA', currencyDetected: 'USD', items: [
      { extractedModelName: WECO, equipmentType: 'battery', originalCurrency: 'USD', originalPrice: 1500, sourcePage: 1, action: 'update_price' },
      { extractedModelName: 'Panel QA-P580 580W', brand: 'QA', equipmentType: 'panel', originalCurrency: 'USD', originalPrice: 96.5, sourcePage: 2, action: 'create_new' },
    ],
  });
  /** Escanea, aplica las dos filas, confirma y sincroniza. Devuelve la actividad y el equipo creado. */
  async function scanApplySync() {
    reset();
    llm.push({ data: priceList() });
    const scanned = await run('scan_document', { fileId: pdf.id, kind: 'price_list' });
    assert.equal(scanned.status, 'ok', scanned.error?.message);
    const { scan } = scanned.data as { scan: ScanSummary };
    const [update, create] = scan.rows;
    assert.deepEqual([update.suggestedAction, update.equipmentId, create.suggestedAction, create.priceUSD], ['update', 'bat-weco', 'create', 96.5]);
    const pending = await run('apply_scan_draft', { scanId: scan.scanId, rows: [{ rowId: update.rowId, action: 'update' }, { rowId: create.rowId, action: 'create' }] });
    assert.equal(pending.status, 'pending_confirmation', pending.error?.message);
    const confirmed = s().confirmAgentAction(pending.actionId!);
    assert.equal(confirmed.success, true, confirmed.error);
    const activity = s().agentActivity.find((a) => a.tool === 'apply_scan_draft' && a.status === 'applied')!;
    assert.equal(activity.undo?.op, 'catalog');
    const createdId = s().equipmentCatalog.find((e) => e.id !== 'bat-weco')!.id;
    assert.deepEqual(offersOf(createdId).map(([name, price]) => [name, price]), [['Proveedor QA', 96.5]], 'QA-P580 a 96.50 USD');
    assert.deepEqual(offersOf('bat-weco').map(([name, price]) => [name, price]).sort(), [['Otro Proveedor', 1400], ['Proveedor QA', 1500]]);
    const localOrder = JSON.stringify(item(createdId)!.supplierPrices);
    // La huella tal como se guardaba antes de este arreglo: JSON.stringify del estado recién aplicado, con el orden local.
    const { catalogBatchState } = await import('../features/agentTools/catalogBatchUndo');
    const batch = activity.undo!.before as unknown as { updated: Record<string, Record<string, unknown>>; created: Record<string, string[]> };
    const legacyState = catalogBatchState(batch);
    const legacyFingerprint = JSON.stringify(legacyState);
    assert.notEqual(legacyFingerprint, JSON.stringify(jsonbClone(legacyState)), 'la huella heredada no está en orden JSONB');
    await syncCatalog();
    assert.deepEqual(equipmentPushes.at(-1)?.slice().sort(), ['bat-weco', createdId].sort(), 'los dos equipos se enviaron y el ACK los sustituyó');
    assert.deepEqual(s().equipmentChanges, {}, 'nada queda pendiente tras el ACK');
    assert.notEqual(JSON.stringify(item(createdId)!.supplierPrices), localOrder, 'el ACK dejó las ofertas en orden JSONB');
    // Un segundo sync solo hace pull (ya en orden JSONB): tampoco es un cambio.
    await syncCatalog();
    return { activityId: activity.id, createdId, legacyFingerprint, observationIds: activity.undo?.priceObservationIds ?? [] };
  }
  const BLOCKED = /El catálogo cambió después en esos equipos/;
  try {
    // Sin conflicto: el deshacer funciona tras el sync.
    {
      const { activityId, createdId, observationIds } = await scanApplySync();
      assert.ok(observationIds.length >= 2, 'el lote registró los precios vistos');
      const undone = s().undoAgentActivity(activityId);
      assert.deepEqual(undone, { success: true }, `deshacer tras sync: ${undone.error}`);
      assert.equal(item(createdId), undefined, 'el equipo creado desaparece del catálogo');
      assert.deepEqual(offersOf('bat-weco'), [['Otro Proveedor', 1400, 'in_stock']], 'el actualizado vuelve a su oferta anterior');
      for (const id of observationIds) assert.ok(s().pricePending.voids.some((v) => v.id === id), `el precio ${id} queda anulado`);
      assert.equal(s().agentActivity.find((a) => a.id === activityId)?.status, 'undone');
    }
    // Conflictos reales tras el sync: TODOS bloquean.
    const realChanges: Array<[string, (createdId: string) => void | Promise<void>]> = [
      ['precio de la oferta', () => editItem('bat-weco', (e) => ({ supplierPrices: e.supplierPrices!.map((o) => (o.supplierName === 'Proveedor QA' ? { ...o, priceUSD: 1490 } : o)) }))],
      ['disponibilidad', () => editItem('bat-weco', (e) => ({ supplierPrices: e.supplierPrices!.map((o) => (o.supplierName === 'Proveedor QA' ? { ...o, stockStatus: 'on_order' } : o)) }))],
      ['nombre del creado', (createdId) => editItem(createdId, () => ({ displayName: 'QA-P580 renombrado' }))],
      ['segunda oferta', (createdId) => editItem(createdId, (e) => ({ supplierPrices: [...e.supplierPrices!, { id: 'sp-extra', supplierName: 'Tercero', priceUSD: 90, stockStatus: 'in_stock', updatedAt: '2026-12-05T00:00:00.000Z' }] }))],
      ['oferta borrada', () => editItem('bat-weco', (e) => ({ supplierPrices: e.supplierPrices!.filter((o) => o.supplierName !== 'Proveedor QA') }))],
      ['edición externa (pull)', async () => {
        const remote = equipmentRows.get('bat-weco')!;
        equipmentRows.set('bat-weco', jsonbClone({ ...remote, version: remote.version! + 1, supplierPrices: remote.supplierPrices!.map((o) => (o.supplierName === 'Proveedor QA' ? { ...o, priceUSD: 1450 } : o)) }));
        await syncCatalog();
        assert.equal(offersOf('bat-weco').find(([name]) => name === 'Proveedor QA')?.[1], 1450, 'el pull trajo la edición externa');
      }],
    ];
    for (const [label, change] of realChanges) {
      const { activityId, createdId } = await scanApplySync();
      await change(createdId);
      const catalogBefore = structuredClone(s().equipmentCatalog);
      const refused = s().undoAgentActivity(activityId);
      assert.equal(refused.success, false, `${label}: debe bloquear el deshacer`);
      assert.match(refused.error ?? '', BLOCKED, label);
      assert.deepEqual(s().equipmentCatalog, catalogBefore, `${label}: un deshacer rechazado no escribe`);
      assert.ok(item(createdId), `${label}: el equipo creado sigue ahí`);
      assert.equal(s().agentActivity.find((a) => a.id === activityId)?.status, 'applied');
    }
    // Huella heredada del lote (sin ordenar, persistida antes del arreglo): sigue sirviendo tras el sync, y bloquea si hubo cambio.
    for (const changed of [false, true]) {
      const { activityId, legacyFingerprint: legacy } = await scanApplySync();
      store.setState({ agentActivity: s().agentActivity.map((a) => (a.id === activityId ? { ...a, undo: { ...a.undo!, afterFingerprint: legacy } } : a)) });
      if (changed) editItem('bat-weco', (e) => ({ supplierPrices: e.supplierPrices!.map((o) => (o.supplierName === 'Proveedor QA' ? { ...o, priceUSD: 1499 } : o)) }));
      const result = s().undoAgentActivity(activityId);
      assert.equal(result.success, !changed, `huella heredada, ${changed ? 'con' : 'sin'} cambio: ${result.error}`);
      if (changed) assert.match(result.error ?? '', BLOCKED);
    }
    // `update_supplier_price` → confirmar → sync JSONB → deshacer: funciona; con un cambio real posterior, bloquea.
    for (const changed of [false, true]) {
      reset();
      const mcp = { source: 'mcp' as const, owner: assistantOwner(), clientLabel: 'qa' };
      const pending = await executeAgentTool({ name: 'update_supplier_price', args: { equipmentId: 'bat-weco', offerId: 'sp-old', priceUSD: 1380, stockStatus: 'on_order' } }, mcp);
      assert.equal(pending.status, 'pending_confirmation');
      const confirmed = s().confirmAgentAction((pending as { actionId: string }).actionId);
      assert.equal(confirmed.success, true, confirmed.error);
      assert.deepEqual(offersOf('bat-weco'), [['Otro Proveedor', 1380, 'on_order']]);
      const before = JSON.stringify(item('bat-weco')!.supplierPrices);
      await syncCatalog();
      assert.notEqual(JSON.stringify(item('bat-weco')!.supplierPrices), before, 'el ACK reordenó la oferta');
      const activityId = s().agentActivity.find((a) => a.tool === 'update_supplier_price')!.id;
      if (changed) editItem('bat-weco', (e) => ({ supplierPrices: e.supplierPrices!.map((o) => ({ ...o, priceUSD: 1370 })) }));
      const result = s().undoAgentActivity(activityId);
      if (!changed) {
        assert.deepEqual(result, { success: true }, `update_supplier_price tras sync: ${result.error}`);
        assert.deepEqual(offersOf('bat-weco'), [['Otro Proveedor', 1400, 'in_stock']]);
      } else {
        assert.equal(result.success, false);
        assert.match(result.error ?? '', /El equipo cambió después/);
        assert.deepEqual(offersOf('bat-weco'), [['Otro Proveedor', 1370, 'on_order']]);
      }
    }
    resetAssistantToolPorts();
    // ── 3. P3a: propuestas → sync real (ACK JSONB de `data`) → deshacer ───────────────────────────────────────────────────
    const projectRows = new Map<string, ProjectSimulation>();
    const projectPushes: string[][] = [];
    SyncService.pullProjects = async () => ({ success: true, projects: [...projectRows.values()].map((p) => jsonbClone(p)), deletedIds: [], serverTimestamp: new Date().toISOString(), count: projectRows.size });
    SyncService.getProject = async (_url, _token, id) => {
      const row = projectRows.get(id);
      return row ? { success: true, project: jsonbClone(row) } : { success: false, notFound: true, error: 'Proyecto no encontrado' };
    };
    SyncService.pushProjects = async (_url, _token, items) => {
      projectPushes.push(items.map((p) => p.id));
      const results: SyncPushOutcome[] = items.map((p) => {
        const prior = projectRows.get(p.id);
        if (prior && prior.version !== p.baseVersion) return { id: p.id, originalId: p.id, status: 'conflict', reason: 'version_conflict', serverVersion: prior.version ?? 0, serverProject: jsonbClone(prior) };
        const version = (prior?.version ?? 0) + 1;
        const saved = jsonbClone({ ...structuredClone(p), version, baseVersion: version, syncStatus: 'synced' } as ProjectSimulation);
        projectRows.set(p.id, saved);
        return { id: p.id, originalId: p.id, status: prior ? 'updated' : 'created', version, project: jsonbClone(saved) };
      });
      return { success: true, results };
    };
    const ok = async () => ({ success: true, message: 'sintético' });
    const resetProjects = () => {
      reset();
      projectRows.clear();
      projectPushes.length = 0;
      const seeded = baseProject();
      projectRows.set(seeded.id, jsonbClone(seeded));
      store.setState({
        syncFoldersWithServer: ok, syncClientsWithServer: ok, syncQuotationsWithServer: ok, syncQuotationLibraryWithServer: async () => undefined,
        syncEquipmentWithServer: ok, syncOrganizationCompanyProfile: ok, syncPriceObservations: (async () => ({ success: true })) as never,
      } as never);
    };
    const project = () => s().projects.find((p) => p.id === 'p-undo-sync')!;
    const syncProjects = async () => {
      const result = await s().syncProjectsWithServer(true);
      assert.equal(result.success, true, result.message);
      assert.equal(project().syncStatus, 'synced', 'el ACK confirmó la propuesta');
    };
    const PROJECT_BLOCKED = /La propuesta cambió después/;
    /** `set_document_layout` aplicado y sincronizado; devuelve la actividad y la personalización anterior. */
    async function layoutApplied() {
      resetProjects();
      const before = structuredClone(project().customization);
      const applied = await run('set_document_layout', { proposalId: 'p-undo-sync', hiddenSections: ['costMatrix', 'roi'], themeId: 'navy' });
      assert.equal(applied.status, 'applied', applied.error?.message);
      assert.equal(project().customization?.layout?.themeId, 'navy');
      assert.equal(project().syncStatus, 'pending');
      return { activityId: applied.activityId!, before };
    }
    // Sin conflicto: `undoAssistantActivity` y `undo_change` revierten exactamente tras el sync.
    for (const via of ['panel', 'undo_change'] as const) {
      const { activityId, before } = await layoutApplied();
      const localOrder = JSON.stringify(project().customization);
      await syncProjects();
      assert.deepEqual(projectPushes, [['p-undo-sync']]);
      assert.notEqual(JSON.stringify(project().customization), localOrder, 'el ACK dejó la personalización en orden JSONB');
      if (via === 'panel') {
        const result = undoAssistantActivity(activityId);
        assert.deepEqual(result, { success: true }, `deshacer layout tras sync: ${result.error}`);
      } else {
        const result = await run('undo_change', { proposalId: 'p-undo-sync', activityId });
        assert.equal(result.status, 'applied', result.error?.message);
      }
      assert.deepEqual(project().customization, before, `${via}: la personalización vuelve exactamente a la anterior`);
      assert.equal(s().agentActivity.find((a) => a.id === activityId)?.status, 'undone');
    }
    // Conflictos reales tras el sync: TODOS bloquean (y el panel deja de ofrecerlo: `permanent`).
    const projectChanges: Array<[string, () => void | Promise<void>]> = [
      ['tema cambiado después', () => { s().updateProjectById('p-undo-sync', (p) => ({ customization: { ...p.customization!, layout: { ...p.customization!.layout!, themeId: 'emerald' } } })); }],
      ['PDF adjunto añadido', () => { s().updateProjectById('p-undo-sync', (p) => ({ customization: { ...p.customization!, attachedPdfs: [...(p.customization!.attachedPdfs ?? []), { id: 'att-qa', fileName: 'qa.pdf', fileSize: 10, pageCount: 1, title: 'QA', uploadedAt: '2026-12-05T00:00:00.000Z', enabled: true, addToTableOfContents: false }] } } as Partial<ProjectSimulation>)); }],
      ['texto del documento', async () => {
        const texts = await run('set_document_texts', { proposalId: 'p-undo-sync', texts: [{ key: 'quotation.warranty.panel', text: 'Garantía QA tras sync' }] });
        assert.equal(texts.status, 'applied', texts.error?.message);
      }],
    ];
    for (const [label, change] of projectChanges) {
      const { activityId } = await layoutApplied();
      await syncProjects();
      await change();
      const customization = structuredClone(project().customization);
      const refused = undoAssistantActivity(activityId);
      assert.equal(refused.success, false, `${label}: debe bloquear`);
      assert.match(refused.error ?? '', PROJECT_BLOCKED, label);
      assert.equal(refused.permanent, true, `${label}: el cambio posterior es real (permanente)`);
      assert.deepEqual(project().customization, customization, `${label}: un deshacer rechazado no escribe`);
      const viaTool = await run('undo_change', { proposalId: 'p-undo-sync', activityId });
      assert.equal(viaTool.status, 'error', `${label}: undo_change también se niega`);
      assert.match(viaTool.error?.message ?? '', PROJECT_BLOCKED);
    }
    // `edit_proposal` (cliente y equipos) por la vía del registro (`activeProjectId: ''`): funciona tras sync; con edición real, bloquea.
    for (const changed of [false, true]) {
      resetProjects();
      const before = pickFields(project(), ['client', 'specs', 'rates', 'financials', 'monthlyConsumption', 'customization']);
      const edited = await run('edit_proposal', { proposalId: 'p-undo-sync', ops: [
        { op: 'set', path: 'client.name', valueJson: '"Cliente QA Sync"' },
        { op: 'set', path: 'specs.panels[0].count', valueJson: String((project().specs.panels?.[0]?.count ?? 10) + 2) },
      ] });
      assert.equal(edited.status, 'applied', JSON.stringify(edited.error));
      assert.equal(s().activeProjectId, '', 'sin propuesta abierta: el deshacer va por la actividad (registry)');
      const localOrder = JSON.stringify(project().specs);
      await syncProjects();
      assert.notEqual(JSON.stringify(project().specs), localOrder, 'el ACK reordenó las secciones');
      if (changed) s().updateProjectById('p-undo-sync', (p) => ({ client: { ...p.client, contactPerson: 'Ing. Manual tras sync' } }));
      const result = undoAssistantActivity(edited.activityId!);
      if (!changed) {
        assert.deepEqual(result, { success: true }, `edit_proposal tras sync: ${result.error}`);
        assert.deepEqual(pickFields(project(), Object.keys(before)), before, 'las seis secciones vuelven a las anteriores');
      } else {
        assert.equal(result.success, false);
        assert.match(result.error ?? '', PROJECT_BLOCKED);
        assert.equal(result.permanent, true);
        assert.equal(project().client.name, 'Cliente QA Sync');
      }
    }
    // Compatibilidad: actividad persistida con la huella anterior (sin ordenar) → tras sync JSONB funciona; con cambio real, bloquea.
    for (const changed of [false, true]) {
      const { activityId, before } = await layoutApplied();
      const legacy = JSON.stringify(pickFields(project(), ['customization']));
      store.setState({ agentActivity: s().agentActivity.map((a) => (a.id === activityId ? { ...a, undo: { ...a.undo!, afterFingerprint: legacy } } : a)) });
      await syncProjects();
      assert.notEqual(JSON.stringify(pickFields(project(), ['customization'])), legacy, 'tras el sync la huella heredada ya no coincide byte a byte');
      if (changed) s().updateProjectById('p-undo-sync', (p) => ({ customization: { ...p.customization!, layout: { ...p.customization!.layout!, themeId: 'emerald' } } }));
      const result = undoAssistantActivity(activityId);
      if (!changed) {
        assert.deepEqual(result, { success: true }, `huella heredada tras sync: ${result.error}`);
        assert.deepEqual(project().customization, before);
      } else {
        assert.equal(result.success, false);
        assert.match(result.error ?? '', PROJECT_BLOCKED);
        assert.equal(result.permanent, true);
      }
    }
    // Regresión P2: equipos creados desde ficha o lista de precios vigilan todo su contenido editable (sin metadatos de sync).
    {
      const { catalogBatchFingerprint, WATCH_ALL_EDITABLE_FIELDS } = await import('../features/agentTools/catalogBatchUndo');
      const createdId = 'eq-created-guard-qa';
      const baseItem = {
        id: createdId,
        type: 'panel' as const,
        brand: 'QA Solar',
        modelSeries: 'QA-600M',
        displayName: 'QA Solar QA-600M (600W)',
        powerW: 600,
        efficiencyPct: 22.1,
        isCustom: true,
        createdAt: '2026-12-06T00:00:00.000Z',
        updatedAt: '2026-12-06T00:00:00.000Z',
        supplierPrices: [{ id: 'sp-1', supplierName: 'Prov QA', priceUSD: 95, updatedAt: '2026-12-06T00:00:00.000Z', source: 'ai_scan' as const }],
      };
      const makeEntry = (before: { updated: Record<string, Record<string, unknown>>; created: Record<string, string[]> }) => {
        const id = `act-created-guard-${Math.random().toString(36).slice(2)}`;
        store.setState({
          agentActivity: [{
            id,
            source: 'app-assistant',
            tool: 'apply_scan_draft',
            kind: 'guarded',
            title: 'Importar equipo QA',
            changes: [{ label: 'Equipo', value: baseItem.displayName }],
            status: 'applied',
            at: new Date().toISOString(),
            targetType: 'equipment',
            targetId: createdId,
            undo: { op: 'catalog', before, afterFingerprint: catalogBatchFingerprint(before) },
          }],
        });
        return id;
      };
      // 1. Cambios solo en metadatos de sync (version, baseVersion, updatedAt, organizationId, syncServerUrl) permiten deshacer.
      store.setState({ equipmentCatalog: [structuredClone(baseItem)] });
      const syncOnlyId = makeEntry({ updated: {}, created: { [createdId]: [WATCH_ALL_EDITABLE_FIELDS] } });
      store.setState({
        equipmentCatalog: [{
          ...structuredClone(baseItem),
          version: 2,
          baseVersion: 2,
          organizationId: s().syncSettings.currentUser?.organizationId,
          syncServerUrl: s().syncSettings.serverUrl,
          updatedAt: '2026-12-06T01:00:00.000Z',
        }],
      });
      const undoAfterMeta = undoAssistantActivity(syncOnlyId);
      assert.deepEqual(undoAfterMeta, { success: true }, `solo metadatos de sync deben permitir deshacer: ${undoAfterMeta.error}`);
      assert.equal(s().equipmentCatalog.some((e) => e.id === createdId), false, 'el equipo sin ediciones posteriores se elimina al deshacer');
      // 2. Una edición posterior en cualquier campo editable (p. ej. powerW 600 → 650 o brand) bloquea el borrado y conserva la edición.
      for (const [label, patch] of [
        ['powerW 600→650', { powerW: 650 }],
        ['brand editada', { brand: 'QA Solar Editado' }],
        ['peso añadido', { weightKg: 32.5 }],
      ] as const) {
        store.setState({ equipmentCatalog: [structuredClone(baseItem)] });
        const actId = makeEntry({ updated: {}, created: { [createdId]: [WATCH_ALL_EDITABLE_FIELDS] } });
        store.setState({ equipmentCatalog: [{ ...structuredClone(baseItem), ...patch }] });
        const blocked = undoAssistantActivity(actId);
        assert.equal(blocked.success, false, `${label}: debe bloquear el borrado`);
        assert.match(blocked.error ?? '', /El catálogo cambió después/, label);
        const kept = s().equipmentCatalog.find((e) => e.id === createdId);
        assert.ok(kept, `${label}: el equipo editado debe conservarse`);
        for (const [k, v] of Object.entries(patch)) assert.equal((kept as unknown as Record<string, unknown>)[k], v);
      }
      // 3. Compatibilidad con entradas heredadas que listan campos explícitos (`['displayName', 'modelSeries']`).
      store.setState({ equipmentCatalog: [structuredClone(baseItem)] });
      const legacyActId = makeEntry({ updated: {}, created: { [createdId]: ['displayName', 'modelSeries'] } });
      const legacyUndo = undoAssistantActivity(legacyActId);
      assert.deepEqual(legacyUndo, { success: true }, `compatibilidad de entrada heredada: ${legacyUndo.error}`);
    }
  } finally {
    Object.assign(SyncService, originals);
    resetAssistantToolPorts();
    resetScanDrafts();
  }
});

done();
