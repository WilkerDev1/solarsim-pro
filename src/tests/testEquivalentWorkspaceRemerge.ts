/**
 * Volver a fusionar un resultado ya fusionado (`mergeEquivalentWorkspaces`) no cambia nada y termina pronto.
 *
 *  1. Dos documentos iguales tal como estaban guardados cuyas referencias acaban siendo distintas.
 *  2. Enlaces entre propuestas en ciclo: si no se estabilizan se corta pronto, y con varios resultados estables se repite el
 *     de la fusión anterior.
 *  3. Parejas de espacios aleatorias con semilla fija: fusionar una, dos y tres veces da lo mismo, sin enlaces a ids que no
 *     existen y sin perder ningún documento ni precio pendiente; un registro de precio con el mismo id lleva el mismo
 *     contenido (la API rechaza el mismo id con otro).
 */
import assert from 'node:assert/strict';
import { emptyWorkspace, type OrganizationWorkspace } from '../store/sync/organizationWorkspace';
import { mergeEquivalentWorkspaces } from '../store/sync/workspaceMerge';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { featureScope } from '../../shared/applicationFeatures';
import { emptyQuotationContent } from '../../shared/quotations';
import type { ProjectSimulation, SolarEquipmentItem } from '../types';
import type { QuotationRecord } from '../types/quotation';
import type { QuotationSignature } from '../types/quotationLibrary';

type Full = Required<OrganizationWorkspace>;
const PINNED = 'https://solarsim.electsun.net';
const ORG = 'org-qa-refusion';
const SCOPE = featureScope(PINNED, ORG);
const USER = 'u-qa';
const stamp = '2026-12-01T12:00:00.000Z';

const ws = (partial: Partial<Full> = {}): Full => ({ ...(emptyWorkspace() as Full), equipmentCatalog: [], ...partial });
const change = () => ({ revision: 'rev', ownerId: USER, baseVersion: 1 });
const changesOf = (items: readonly { id: string }[]) => Object.fromEntries(items.map((item) => [item.id, change()]));
const base = structuredClone(BENCHMARK_PROJECT) as ProjectSimulation;
const project = (id: string, name: string, extra: Partial<ProjectSimulation> = {}): ProjectSimulation => ({ ...base, id, createdAt: stamp, updatedAt: stamp, client: { ...base.client, name, projectId: `SP-2026-${id}`, quoteNumber: `C-${id}` }, organizationId: ORG, syncServerUrl: PINNED, version: 3, baseVersion: 3, isDeleted: false, syncStatus: 'pending', ...extra });
const link = (parentId: string | null) => ({ parentId, color: '#123456' }) as unknown as ProjectSimulation['proposalLink'];
const quotation = (id: string, label: string, extra: Partial<QuotationRecord> = {}): QuotationRecord => ({ ...emptyQuotationContent('2026-12-01', { projectLabel: label }), id, number: 'COT-2026-0001', version: 2, baseVersion: 2, createdById: USER, createdBy: 'QA', createdAt: stamp, updatedAt: stamp, ...extra });
const equipment = (id: string, name: string): SolarEquipmentItem => ({ id, type: 'panel', brand: 'X', modelSeries: 'X', displayName: name, organizationId: ORG, syncServerUrl: PINNED, version: 1, baseVersion: 1, createdAt: stamp, updatedAt: stamp });
const signature = (id: string, name: string, isDefault: boolean): QuotationSignature => ({ id, kind: 'signature', name, role: '', image: `data:image/png;base64,${name}`, isDefault, version: 1, baseVersion: 1, createdById: USER, createdBy: 'QA', createdAt: stamp, updatedAt: stamp });
const merge = (a: OrganizationWorkspace, b: OrganizationWorkspace) => mergeEquivalentWorkspaces(a, b, SCOPE) as Full;
const plain = <T,>(value: T): T => JSON.parse(JSON.stringify(value));

const failures: string[] = [];
function check(name: string, run: () => void) {
  try { run(); } catch (error) { failures.push(`✗ ${name}\n    ${(error as Error).message.split('\n').slice(0, 25).join('\n    ')}`); }
}
/** Segunda y tercera fusión, con el mismo secundario y consigo mismo: nada cambia. */
function assertStable(merged: Full, b: Full, label = '') {
  const expected = plain(merged);
  const twice = merge(merged, b);
  assert.deepEqual(plain(twice), expected, `${label}segunda fusión`);
  assert.deepEqual(plain(merge(twice, b)), expected, `${label}tercera fusión`);
  assert.deepEqual(plain(merge(merged, merged)), expected, `${label}consigo mismo`);
}

// ── 1. Iguales tal como estaban guardados, distintos con sus referencias resueltas ───────────────────────────────────

for (const trashedSide of ['A', 'B'] as const) check(`cotización igual en los dos lados y su propuesta en la papelera solo en ${trashedSide}: una, con la propuesta viva`, () => {
  const side = (tag: 'A' | 'B') => {
    const quotations = [quotation('q', 'Obra', { sourceProjectId: 'P' })];
    return ws({ projects: [project('P', `Propuesta ${tag}`, { isDeleted: tag === trashedSide })], quotations, quotationChanges: changesOf(quotations) });
  };
  const b = side('B');
  const merged = merge(side('A'), b);
  assert.deepEqual(merged.quotations.map((q) => [q.id, q.sourceProjectId]), [['q', 'P']]);
  assert.equal(merged.projects.find((p) => p.id === 'P')?.isDeleted, false, 'el id se lo queda la propuesta viva');
  assertStable(merged, b);
});

check('cotización igual en los dos lados y su propuesta viva y distinta en cada uno: una cotización por propuesta', () => {
  const side = (tag: 'A' | 'B') => {
    const quotations = [quotation('q', 'Obra', { sourceProjectId: 'P' })];
    return ws({ projects: [project('P', `Propuesta ${tag}`)], quotations, quotationChanges: changesOf(quotations) });
  };
  const b = side('B');
  const merged = merge(side('A'), b);
  const copy = merged.projects.find((p) => p.id !== 'P')!;
  assert.deepEqual(merged.quotations.map((q) => [q.projectLabel, q.sourceProjectId]), [['Obra', 'P'], ['Obra (copia local)', copy.id]]);
  assertStable(merged, b);
});

check('propuesta igual en los dos lados y su principal en la papelera solo en el principal: conserva el enlace', () => {
  const side = (tag: 'A' | 'B') => ws({ projects: [project('P', `Principal ${tag}`, { isDeleted: tag === 'A' }), project('H', 'Hija', { proposalLink: link('P') })] });
  const b = side('B');
  const merged = merge(side('A'), b);
  assert.deepEqual(merged.projects.filter((p) => p.client.name.startsWith('Hija')).map((p) => [p.id, p.proposalLink?.parentId]), [['H', 'P']]);
  assertStable(merged, b);
});

// ── 2. Enlaces en ciclo que no se estabilizan ────────────────────────────────────────────────────────────────────────

/**
 * Anillos de propuestas iguales en los dos espacios: cada una cuelga de la siguiente. En el principal, que ya se fusionó
 * antes, `copied` de ellas cuelgan de la copia de la siguiente: son iguales en los dos lados solo si esa siguiente se vuelve
 * a copiar. Con un número impar de esos enlaces la condición da la vuelta al anillo negada y no hay punto fijo. Sin
 * `withCopies` esas copias ya no están (se vaciaron de la papelera): no queda rastro de la fusión anterior.
 */
function rings(sizes: readonly number[], copied: (size: number) => number, loose: number, withCopies: boolean): { a: Full; b: Full } {
  const a: ProjectSimulation[] = [];
  const b: ProjectSimulation[] = [];
  for (const [ring, size] of sizes.entries()) {
    const id = (index: number) => `r${ring}-${index % size}`;
    const docs = Array.from({ length: size }, (_, index) => project(id(index), `Anillo ${ring} ${index}`, { proposalLink: link(id(index + 1)) }));
    const copyOf = (index: number) => merge(ws({ projects: [project(id(index), 'Otra')] }), ws({ projects: [docs[index % size]] })).projects.find((p) => p.id !== id(index))!;
    const copies = Array.from({ length: copied(size) }, (_, index) => copyOf(index + 1));
    a.push(...docs.map((doc, index) => (copies[index] ? { ...doc, proposalLink: link(copies[index].id) } : doc)), ...(withCopies ? copies : []));
    b.push(...docs);
  }
  for (let index = 0; index < loose; index++) {
    a.push(project(`s${index}`, `Suelta ${index}`));
    b.push(project(`s${index}`, `Suelta ${index}`));
  }
  return { a: ws({ projects: a }), b: ws({ projects: b }) };
}

// El primero repite estado enseguida; antes seguía hasta el tope (una pasada por propuesta). Los segundos solo lo repiten
// tras el mínimo común múltiplo de sus vueltas: los corta el número de niveles posibles. El plazo es holgado a propósito.
for (const withCopies of [true, false]) for (const [name, sizes, copied, loose] of [
  ['un anillo entre 555 propuestas', [3], (size: number) => size, 552],
  ['anillos de 5, 7, 11, 13, 17 y 19', [5, 7, 11, 13, 17, 19], () => 1, 0],
] as const)
  check(`${name}${withCopies ? '' : ', sin las copias anteriores'}: termina pronto y cada enlace apunta a una propuesta que existe`, () => {
    const { a, b } = rings(sizes, copied, loose, withCopies);
    const started = performance.now();
    const merged = merge(a, b);
    const elapsed = performance.now() - started;
    assert.ok(elapsed < 5_000, `tardó ${Math.round(elapsed)} ms`);
    const present = new Set(merged.projects.map((p) => p.id));
    assert.equal(present.size, merged.projects.length, 'sin ids repetidos');
    for (const p of merged.projects) assert.ok(!p.proposalLink?.parentId || present.has(p.proposalLink.parentId), `${p.id} cuelga de ${p.proposalLink?.parentId}`);
    for (const p of [...a.projects, ...b.projects]) assert.ok(present.has(p.id), `se perdió ${p.id}`);
    assertStable(merged, b);
  });

check('enlaces con varios resultados estables: refusionar repite el de la primera fusión', () => {
  const a = ws({ projects: [project('p0', 'uno', { isDeleted: true, proposalLink: link('p2') }), project('p2', 'uno', { proposalLink: link('p3') }), project('p3', 'uno', { isDeleted: true, proposalLink: link('p2') })] });
  const b = ws({ projects: [project('p0', 'uno', { isDeleted: true, proposalLink: link('p2') }), project('p2', 'uno', { proposalLink: link('p0') }), project('p3', 'uno', { proposalLink: link('p0') })] });
  assertStable(merge(a, b), b);
});

// ── 3. Parejas aleatorias ────────────────────────────────────────────────────────────────────────────────────────────

/** Generador con semilla (mulberry32): la misma semilla da siempre los mismos espacios. */
function seeded(seed: number) {
  let state = seed >>> 0;
  const next = () => { state = (state + 0x6d2b79f5) >>> 0; let t = state; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return { chance: (p: number) => next() < p, pick: <T,>(items: readonly T[]): T => items[Math.floor(next() * items.length)] };
}
type Random = ReturnType<typeof seeded>;
const PROJECTS = ['p1', 'p2', 'p3', 'p4'];

/** Un espacio pequeño con pocos ids y pocos nombres: los choques, iguales y distintos, son frecuentes. */
function randomSide(r: Random): Full {
  const name = () => r.pick(['uno', 'dos']);
  const maybe = (ids: readonly string[]) => (r.chance(0.6) ? r.pick(ids) : undefined);
  const some = <T,>(ids: readonly string[], make: (id: string) => T) => ids.filter(() => r.chance(0.75)).map(make);
  const dirty = <T extends { id: string }>(items: T[]) => changesOf(items.filter(() => r.chance(0.75)));
  const folders = some(['f'], (id) => ({ id, name: name(), visibility: 'organization', organizationId: ORG, createdById: USER, version: 1, baseVersion: 1, createdAt: stamp, updatedAt: stamp })) as unknown as Full['folders'];
  const clients = some(['c'], (id) => ({ id, name: name(), organizationId: ORG, createdById: USER, version: 1, baseVersion: 1, createdAt: stamp, updatedAt: stamp })) as unknown as Full['clients'];
  const equipmentCatalog = some(['e'], (id) => equipment(id, name()));
  const signatures = some(['s1', 's2'], (id) => signature(id, name(), r.chance(0.5)));
  const projects = some(PROJECTS, (id) => project(id, name(), {
    isDeleted: r.chance(0.3), syncStatus: r.chance(0.85) ? 'pending' : 'synced', folderId: maybe(['f']), clientId: maybe(['c']),
    specs: { panels: [{ id: 'g', brandModel: 'x', quantity: 1, catalogItemId: maybe(['e']) }] } as unknown as ProjectSimulation['specs'],
    ...(r.chance(0.7) ? { proposalLink: link(r.pick(PROJECTS.filter((other) => other !== id))) } : {}),
  }));
  const quotations = some(['q1', 'q2'], (id) => quotation(id, name(), {
    folderId: maybe(['f']), clientId: maybe(['c']), sourceProjectId: maybe(PROJECTS), status: r.pick(['draft', 'issued']),
    design: { ...emptyQuotationContent('2026-12-01').design, showSignature: r.chance(0.7), ...(r.chance(0.5) ? { signatureId: r.pick(['s1', 's2']) } : {}) },
    items: [{ id: 'l', description: 'x', quantity: 1, unitPrice: 1, catalogItemId: maybe(['e']) }] as unknown as QuotationRecord['items'],
  }));
  const gone = <T extends { id: string }>(id: string, items: readonly T[]) => (!items.some((item) => item.id === id) && r.chance(0.4) ? [{ id, baseVersion: 1, scope: SCOPE, operationId: 'x' }] : []);
  return ws({
    folders, folderChanges: dirty(folders), folderDeletionQueue: gone('f', folders) as unknown as Full['folderDeletionQueue'],
    clients, clientChanges: dirty(clients), clientDeletionQueue: gone('c', clients) as unknown as Full['clientDeletionQueue'],
    equipmentCatalog, equipmentChanges: Object.fromEntries(Object.keys(dirty(equipmentCatalog)).map((id) => [id, { scope: SCOPE, baseVersion: 1, revision: 'x' }])),
    quotationLibrary: { signatures: { items: signatures, changes: dirty(signatures), deletions: [], cursor: null }, templates: { items: [], changes: {}, deletions: [], cursor: null } },
    projects, projectDeletionQueue: gone('p1', projects) as unknown as Full['projectDeletionQueue'],
    quotations, quotationChanges: dirty(quotations), quotationDeletionQueue: gone('q1', quotations) as unknown as Full['quotationDeletionQueue'],
  });
}

/**
 * Precios en cola, sobre una pareja ya creada: el mismo id es siempre el mismo registro, esté en un espacio o en los dos.
 * Con su propio generador: las semillas siguen dando los mismos documentos.
 */
function withRandomPrices(seed: number, ...sides: [Full, Full]): [Full, Full] {
  const r = seeded(seed ^ 0x5bd1e995);
  const po = (n: number) => `po-00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const common = { priceUSD: 100, observedAt: stamp, scope: SCOPE, userId: USER };
  const records = [
    { ...common, id: po(3), equipmentId: r.pick(['e', 'otro']), kind: 'generic' as const, source: 'proposal' as const, derivedFromId: po(r.pick([1, 2])) },
    { ...common, id: po(1), equipmentId: r.pick(['e', 'otro']), kind: 'observation' as const, source: 'proposal' as const, projectId: r.pick(PROJECTS) },
    { ...common, id: po(2), equipmentId: r.pick(['e', 'otro']), kind: 'observation' as const, source: 'proposal' as const, projectId: r.pick(PROJECTS) },
  ];
  return sides.map((side) => {
    const observations = records.filter(() => r.chance(0.7));
    return {
      ...side,
      projects: side.projects.map((p) => (r.chance(0.5) ? { ...p, specs: { ...p.specs, panels: [{ ...p.specs.panels![0], genericPriceInfo: { priceUSD: 100, observedAt: stamp, observationId: po(3) } }] } } : p)),
      pricePending: { observations, voids: observations.filter(() => r.chance(0.2)).map(({ id }) => ({ id, scope: SCOPE, userId: USER })) },
      proposalPriceLive: Object.fromEntries(observations.flatMap((o) => ('projectId' in o ? [[`${o.projectId}|${o.equipmentId}`, o.id]] : []))),
    };
  }) as [Full, Full];
}

/** Las primeras, más las que cambiaban al refusionar en versiones anteriores de la fusión. */
const SEEDS = [...Array.from({ length: Number(process.env.REMERGE_PAIRS) || 450 }, (_, index) => index + 1), 1082, 1223, 1842, 2201, 26384];
check(`${SEEDS.length} parejas aleatorias: refusionar no cambia nada`, () => {
  const broken: string[] = [];
  let first = '';
  for (const seed of SEEDS) {
    const r = seeded(seed);
    const [a, b] = withRandomPrices(seed, randomSide(r), randomSide(r));
    const merged = merge(a, b);
    try {
      const present = new Set(merged.projects.map((p) => p.id));
      for (const id of [...merged.projects.map((p) => p.proposalLink?.parentId), ...merged.quotations.map((q) => q.sourceProjectId)])
        if (id?.startsWith('proj-')) assert.ok(present.has(id), `enlace a una copia que no existe: ${id}`);
      for (const w of [a, b]) {
        for (const p of w.projects.filter((item) => item.syncStatus === 'pending')) assert.ok(merged.projects.some((m) => m.client.name.startsWith(p.client.name) && !!m.isDeleted === !!p.isDeleted), `se perdió la propuesta ${p.id}`);
        for (const q of w.quotations.filter((item) => w.quotationChanges[item.id])) assert.ok(merged.quotations.some((m) => m.projectLabel.startsWith(q.projectLabel)), `se perdió la cotización ${q.id}`);
      }
      const prices = new Map(merged.pricePending.observations.map((o) => [o.id, o]));
      assert.equal(prices.size, merged.pricePending.observations.length, 'registros de precio sin repetir');
      const copyOf = (id: string | undefined, name: string) => id === name || !!id?.startsWith('proj-') || !!id?.startsWith('eq-');
      for (const w of [a, b]) for (const o of w.pricePending.observations) {
        if (prices.has(o.id)) assert.deepEqual(prices.get(o.id), o, `${o.id}: mismo id con otro contenido`);
        else assert.ok(merged.pricePending.observations.some((m) => m.kind === o.kind && copyOf(m.equipmentId, o.equipmentId) && (!o.projectId || copyOf(m.projectId, o.projectId))), `se perdió el precio ${o.id}`);
      }
      const known = new Set([...prices.keys(), ...[a, b].flatMap((w) => w.pricePending.observations.map((o) => o.id)), ...[1, 2, 3].map((n) => `po-00000000-0000-4000-8000-${String(n).padStart(12, '0')}`)]);
      for (const id of [...Object.values(merged.proposalPriceLive), ...merged.pricePending.observations.map((o) => o.derivedFromId), ...merged.projects.map((p) => p.specs.panels?.[0].genericPriceInfo?.observationId)])
        assert.ok(!id || known.has(id), `nombra un precio que no existe: ${id}`);
      assertStable(merged, b);
    } catch (error) { broken.push(String(seed)); first ||= (error as Error).message; }
  }
  assert.equal(broken.length, 0, `${broken.length} de ${SEEDS.length} parejas cambian (semillas ${broken.slice(0, 12).join(', ')}). La primera: ${first}`);
});

if (failures.length) { console.error(`${failures.join('\n')}\n${failures.length} caso(s) fallan.`); process.exit(1); }
console.log('PASS: refusionar un espacio ya fusionado no cambia nada.');
process.exit(0);
