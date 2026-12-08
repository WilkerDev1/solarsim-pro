// El registro del asistente (`agentActivity`) no puede llenar el almacenamiento del navegador. Cada edición guardaba dos
// copias de las secciones de la propuesta con sus logos en base64 (`undo.before` y la huella, que era el JSON entero):
// ~300 KB por cambio, y con los ~5 MB por sitio de localStorage la edición 16 ya no se guardaba («cuota llena»).
// Aquí, con el store real y una cuota como la del navegador: se puede editar sin límite, deshacer sigue funcionando tras
// recargar, lo guardado por versiones anteriores se compacta al abrir y el registro tiene un tope de tamaño.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { DEFAULT_EQUIPMENT_CATALOG } from '../data/defaultEquipmentCatalog';
import { createDeferredJSONStorage } from '../store/persistence/deferredStorage';
import { createPersistedDocumentAssets } from '../store/persistence/persistedDocumentAssets';
import { hydrateSimulationStore } from '../store/persistence/hydrateSimulationStore';
import { AGENT_UNDO_BUDGET, compactAgentActivity } from '../store/agentActivity/compactActivity';
import { digestFingerprint, fingerprint, matchesFingerprint } from '../store/agentActivity/undoFingerprint';
import type { AgentActivityEntry } from '../store/slices/agentSlice';
import type { ProjectSimulation } from '../types';

const KEY = 'solarsim-pro-storage';
/** Chromium: 10 MiB por origen a dos bytes por carácter. */
const QUOTA = 5_242_880;
const data = new Map<string, string>();
const used = () => [...data].reduce((sum, [key, value]) => sum + key.length + value.length, 0);
let refused = 0;
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (key: string) => data.get(key) ?? null,
    removeItem: (key: string) => { data.delete(key); },
    setItem: (key: string, value: string) => {
      if (used() - (data.get(key)?.length ?? 0) + value.length > QUOTA) {
        refused++;
        throw Object.assign(new Error('The quota has been exceeded.'), { name: 'QuotaExceededError', code: 22 });
      }
      data.set(key, value);
    },
  },
});
const image = (seed: string, size = 50_000) => {
  let text = '';
  for (let i = 0; text.length < size; i++) text += createHash('sha256').update(`${seed}-${i}`).digest('base64');
  return `data:image/png;base64,${text.slice(0, size)}`;
};
const logos = ['a', 'b', 'c'].map((seed) => image(seed));
// `customITBISSavedUSD` es heredado y la hidratación lo quita: una propuesta ya abierta antes no lo tiene.
const { customITBISSavedUSD: _legacy, ...financials } = BENCHMARK_PROJECT.financials as ProjectSimulation['financials'] & { customITBISSavedUSD?: number };
const proposal = (id: string): ProjectSimulation => ({
  ...structuredClone(BENCHMARK_PROJECT), id, syncStatus: 'local_only', financials: structuredClone(financials),
  customization: { ...structuredClone(BENCHMARK_PROJECT.customization), coverLogoBase64: logos[0], headerLogoBase64: logos[1], watermarkLogoBase64: logos[2] },
} as ProjectSimulation);
const SECTIONS = ['client', 'specs', 'rates', 'financials', 'monthlyConsumption', 'consumptionEstimate', 'customization'];
const sections = (project: ProjectSimulation) => Object.fromEntries(SECTIONS.map((key) => [key, structuredClone((project as unknown as Record<string, unknown>)[key])]));
/** Entrada como la guardaban las versiones anteriores: huella = JSON entero, con sus imágenes. */
const legacyEntry = (id: string, before: ProjectSimulation, after: ProjectSimulation): AgentActivityEntry => ({
  id, at: '2026-12-07T00:00:00.000Z', source: 'app-assistant', tool: 'edit_proposal', kind: 'draft', targetType: 'project', targetId: before.id,
  title: 'Cambio guardado por la 2.17.0', changes: [], status: 'applied', undo: { before: sections(before), fields: SECTIONS, afterFingerprint: JSON.stringify(sections(after)) },
});

async function run() {
  // ── 1. Huella corta ───────────────────────────────────────────────────────────────────────────────────────────────────
  {
    const value = { b: 1, a: { d: logos[0], c: [1, 2] }, u: undefined };
    const short = digestFingerprint(fingerprint(value));
    assert.ok(short.length < 64, `la huella no lleva el contenido (${short.length})`);
    assert.equal(digestFingerprint(short), short, 'idempotente');
    assert.equal(digestFingerprint(''), '', 'sin huella (papelera) queda igual');
    assert.equal(digestFingerprint('{no es json'), '{no es json', 'una ilegible no pasa a valer');
    assert.equal(digestFingerprint('{"b":1,"a":{"d":2,"c":3}}'), digestFingerprint('{"a":{"c":3,"d":2},"b":1}'), 'una heredada sin ordenar se canoniza');
    assert.ok(matchesFingerprint(short, { a: { c: [1, 2], d: logos[0] }, b: 1 }), 'el orden de claves no cuenta');
    for (const other of [{ ...value, b: 2 }, { ...value, a: { d: logos[0], c: [2, 1] } }, { ...value, a: { d: `${logos[0].slice(0, -1)}!`, c: [1, 2] } }, { ...value, b: null }])
      assert.equal(matchesFingerprint(short, other), false, 'un cambio real nunca coincide');
  }

  // ── 2. Arranque con lo que dejó una versión anterior, casi en el límite ───────────────────────────────────────────────
  const old = proposal('p0');
  const edited = { ...old, client: { ...old.client, name: 'Editado por la 2.17.0' } };
  const projects = [edited, ...Array.from({ length: 5 }, (_, i) => proposal(`p${i + 1}`))];
  const legacy = Array.from({ length: 13 }, (_, i) => legacyEntry(`legacy-${i}`, i ? proposal('p5') : old, i ? proposal('p5') : edited));
  const archived = [legacyEntry('archivada', old, edited)];
  data.set(KEY, JSON.stringify({ state: { projects, activeProjectId: '', workspaceScope: 'local', agentActivity: legacy, organizationWorkspaces: { 'https://otra.invalid|org': { projects: [], agentActivity: archived } } }, version: 0 }));
  assert.ok(used() > QUOTA * 0.9 && used() <= QUOTA, `escenario cerca del límite (${used()})`);

  const { useSimulationStore: store, flushSimulationStorePersistence: flush, settleSimulationStoreAssets: settled } = await import('../store/useSimulationStore');
  const { assistantOwner } = await import('../features/assistant/tools');
  const { executeAssistantToolset } = await import('../features/agentTools/appAssistant/toolset');
  const { undoAssistantActivity } = await import('../features/agentTools/appAssistant/handlers');
  const s = () => store.getState();
  const save = async () => { await settled(); flush(); await settled(); flush(); };
  assert.equal(s().agentActivity.length, 13, 'no se pierde ninguna entrada');
  assert.ok(s().agentActivity.every((entry) => entry.undo!.afterFingerprint.length < 64), 'las huellas heredadas se compactan al abrir');
  assert.ok(s().organizationWorkspaces['https://otra.invalid|org'].agentActivity![0].undo!.afterFingerprint.length < 64, 'también en los espacios archivados');
  assert.deepEqual((s().agentActivity[0].undo!.before as any).customization.coverLogoBase64, logos[0], 'en memoria, la imagen completa');

  store.setState({ appAssistantEnabled: true, equipmentCatalog: structuredClone(DEFAULT_EQUIPMENT_CATALOG), syncSettings: { ...s().syncSettings, currentUser: null, authToken: null, autoSyncEnabled: false } });
  await save();
  // La primera escritura ya cabe pero aún no deja sitio a la clave de imágenes; la siguiente las saca del blob.
  store.setState({ sidebarTheme: s().sidebarTheme === 'dark' ? 'light' : 'dark' });
  await save();
  refused = 0;
  assert.ok(used() < 1_000_000, `el espacio se recupera solo (${used()})`);
  assert.deepEqual(undoAssistantActivity('legacy-0'), { success: true }, 'un cambio de la versión anterior se sigue pudiendo deshacer');
  assert.equal(s().projects.find((p) => p.id === 'p0')!.client.name, old.client.name);

  // ── 3. Muchas ediciones seguidas en varias propuestas: todo se guarda ─────────────────────────────────────────────────
  let call = 0;
  const edit = async (id: string, name: string) => {
    const result = await executeAssistantToolset({ name: 'edit_proposal', args: { proposalId: id, ops: [{ op: 'set', path: 'client.name', valueJson: JSON.stringify(name) }] } },
      { source: 'app-assistant', owner: assistantOwner(), turnId: `t${call}`, callId: `c${call++}` });
    assert.equal(result.status, 'applied', JSON.stringify(result.error));
    return result.activityId!;
  };
  for (let i = 0; i < 120; i++) { await edit(`p${i % 6}`, `Cliente ${i}`); await save(); }
  assert.equal(refused, 0, 'ninguna escritura rechazada por cuota');
  assert.ok(used() < 1_500_000, `120 ediciones caben de sobra (${used()})`);
  const blob = data.get(KEY)!;
  for (const logo of logos) assert.ok(!blob.includes(logo.slice(22, 200)), 'el registro no repite las imágenes');
  assert.equal(JSON.parse(blob).state.projects.find((p: ProjectSimulation) => p.id === 'p5').client.name, 'Cliente 119', 'lo último quedó guardado');

  // ── 4. Recargar y deshacer: vuelve exactamente a lo anterior, con sus logos; si cambió después, se niega ──────────────
  const customization = structuredClone(s().projects.find((p) => p.id === 'p1')!.customization);
  const undoable = await edit('p1', 'Para deshacer');
  const stale = await edit('p2', 'Cambiado después');
  await save();
  await store.persist.rehydrate();
  assert.deepEqual(undoAssistantActivity(undoable), { success: true });
  const restored = s().projects.find((p) => p.id === 'p1')!;
  assert.equal(restored.client.name, 'Cliente 115');
  assert.deepEqual(restored.customization, customization, 'logos intactos');
  s().updateProjectById('p2', (p) => ({ customization: { ...p.customization!, coverLogoBase64: logos[1] } }));
  const blocked = undoAssistantActivity(stale);
  assert.equal(blocked.success, false, 'cambiar solo un logo después también bloquea');
  assert.match(blocked.error ?? '', /La propuesta cambió después/);

  // ── 5. Tope: se pierde el deshacer más antiguo, nunca la entrada ni el más reciente ──────────────────────────────────
  {
    const heavy = (id: string, size: number, undo: Partial<NonNullable<AgentActivityEntry['undo']>> = {}): AgentActivityEntry =>
      ({ ...legacyEntry(id, old, old), undo: { before: { texto: 'x'.repeat(size) }, afterFingerprint: '', ...undo } });
    const third = Math.ceil(AGENT_UNDO_BUDGET / 3);
    const out = compactAgentActivity([heavy('1', third), heavy('2', third), heavy('3', third), heavy('4', 10), heavy('5', 0, { op: 'trash', before: {} })]);
    assert.deepEqual(out.map((entry) => [entry.id, !!entry.undo]), [['1', true], ['2', true], ['3', false], ['4', false], ['5', true]],
      'desde el primero que no cabe, los anteriores tampoco (solo se deshace en orden); la papelera no pesa');
    assert.ok(compactAgentActivity([heavy('único', AGENT_UNDO_BUDGET * 2)])[0].undo, 'el último cambio siempre se puede deshacer');
    const sameImages = Array.from({ length: 40 }, (_, i) => ({ ...legacyEntry(`i${i}`, old, old), undo: { before: { customization: { coverLogoBase64: logos[0] } }, afterFingerprint: '' } }));
    assert.ok(compactAgentActivity(sameImages).every((entry) => entry.undo), 'una imagen repetida cuenta una vez, como se guarda');
    const compact = compactAgentActivity(legacy);
    assert.equal(compactAgentActivity(compact), compact, 'sin cambios, la misma referencia (no provoca escrituras)');
    const odd = [null, { id: 'x' }, { id: 'y', undo: {} }, { id: 'z', undo: { before: null, afterFingerprint: 7 } }] as unknown as AgentActivityEntry[];
    assert.doesNotThrow(() => compactAgentActivity(odd), 'lo guardado irregular no impide abrir la app');
    const state = { ...s(), agentActivity: odd, organizationWorkspaces: {} };
    assert.doesNotThrow(() => hydrateSimulationStore(state));
  }

  // ── 6. Sin sitio para las imágenes nuevas, se guarda con las ya guardadas como referencia ─────────────────────────────
  {
    const NAME = 'qa-registro';
    const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
    const only = image('solo-en-el-registro');
    const map = new Map<string, string>();
    let limit = Infinity;
    const size = () => [...map.values()].reduce((sum, value) => sum + value.length, 0);
    const backing = {
      getItem: (key: string) => map.get(key) ?? null, removeItem: (key: string) => { map.delete(key); },
      setItem: (key: string, value: string) => {
        if (size() - (map.get(key)?.length ?? 0) + value.length > limit) throw Object.assign(new Error('quota'), { name: 'QuotaExceededError' });
        map.set(key, value);
      },
    };
    const many = Array.from({ length: 20 }, (_, i) => proposal(`q${i}`));
    const open = () => { const assets = createPersistedDocumentAssets({ hash: async (text) => sha(text) }); return { assets, storage: createDeferredJSONStorage<any>(() => backing, 5, assets) }; };
    const first = open();
    first.storage.setItem(NAME, { state: { projects: many }, version: 0 });
    first.storage.flush(); await first.assets.settled();
    first.storage.rewrite(NAME, { state: { projects: many }, version: 0 });
    first.storage.flush();
    // Blob de la versión anterior: propuestas con referencia y el registro en línea, con una imagen que no está guardada aparte.
    const inline = Array.from({ length: 8 }, (_, i) => ({ id: `r${i}`, undo: { before: { customization: { coverLogoBase64: logos[0], headerLogoBase64: i ? logos[1] : only } }, afterFingerprint: '' } }));
    const blobState = JSON.parse(map.get(NAME)!).state;
    map.set(NAME, JSON.stringify({ state: { ...blobState, agentActivity: inline }, version: 0 }));
    limit = size() + 1_000;
    const { assets, storage } = open();
    const loaded = (storage.getItem(NAME) as any).state;
    await assets.settled();
    const next = { ...loaded, sidebarTheme: 'light' };
    storage.setItem(NAME, { state: next, version: 0 });
    storage.flush();
    assert.equal(JSON.parse(map.get(NAME)!).state.sidebarTheme, 'light', 'el cambio se guarda aunque la imagen nueva no quepa aparte todavía');
    storage.rewrite(NAME, { state: next, version: 0 });
    storage.flush();
    assert.ok(!map.get(NAME)!.includes(only.slice(22, 200)), 'con el espacio liberado, la siguiente escritura la saca del blob');
    assert.deepEqual((open().storage.getItem(NAME) as any).state, next, 'hidrata idéntico');
  }

  console.log('PASS: el registro del asistente no llena el almacenamiento, se compacta al abrir y conserva el deshacer.');
  process.exit(0);
}
run().catch((error) => { console.error(error); process.exit(1); });
