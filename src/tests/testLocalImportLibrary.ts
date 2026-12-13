/**
 * Firmas, sellos y plantillas al importar lo guardado sin cuenta y al restaurar su copia (docs/WEB_RUNTIME.md): lo importado
 * imprime lo que imprimía, aunque Electsun tenga otra cosa con el mismo id o el equipo sea otro. Puro + store real, sin red.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { useSimulationStore as store } from '../store/useSimulationStore';
import { localBackupPayload, localWorkspaceBackup } from '../features/session/localWorkspaceBackup';
import { printedSignature, printedStamp } from '../features/quotations/library';
import { importLocalWorkspace } from '../store/sync/localImport';
import { emptyWorkspace } from '../store/sync/organizationWorkspace';
import { sha256HexSync } from '../utils/sha256';
import { assetRef } from '../../shared/documentAssets';
import { featureScope } from '../../shared/applicationFeatures';
import { emptyQuotationContent, freezePrintedDesign, validateQuotationTemplate, type QuotationSignature, type QuotationTemplate } from '../../shared/quotations';

const serverUrl = 'https://biblioteca.example.invalid', org = 'org-biblioteca', scope = featureScope(serverUrl, org);
const stamp = '2026-11-01T12:00:00.000Z';
const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const other = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
for (const text of ['', 'abc', 'ñandú €', png, ...[54, 55, 56, 63, 64, 65, 119, 120].map((n) => 'a'.repeat(n))]) assert.equal(sha256HexSync(text), hash(text), text.slice(0, 20));

const meta = (id: string) => ({ id, version: 0, baseVersion: 0, createdById: '', createdBy: '', createdAt: stamp, updatedAt: stamp });
const signer = (id: string, name: string, extra: Partial<QuotationSignature> = {}): QuotationSignature => ({ ...meta(id), kind: 'signature', name, role: 'Ventas', image: png, isDefault: false, ...extra });
const seal = (id: string, image: string, extra: Partial<QuotationSignature> = {}) => signer(id, 'Sello', { kind: 'stamp', role: '', image, isDefault: true, ...extra });
const design = emptyQuotationContent('2026-11-01').design;
const template = (id: string, name: string, extra: object = {}): QuotationTemplate => {
  const valid = validateQuotationTemplate({ name, design, notes: 'Notas', ...extra });
  assert.ok(valid.ok);
  return { ...meta(id), ...valid.value };
};
const library = (signatures: QuotationSignature[], templates: QuotationTemplate[] = [], deleted: string[] = []) => ({
  signatures: { items: signatures, changes: {}, deletions: deleted.map((id) => ({ id, baseVersion: 1 })), cursor: null }, templates: { items: templates, changes: {}, deletions: [], cursor: null },
}) as never;
const ownIssuer = { name: 'Otra Firma SRL', taxId: '', address: '', phone: '', email: '', website: '', logo: '' };
const quotation = (id: string, extra: { design?: object } & Record<string, unknown> = {}) => ({
  ...emptyQuotationContent('2026-11-01', { client: { name: 'Hotel', attention: '', taxId: '', phone: '', email: '', address: '' }, issuer: ownIssuer, items: [{ id: 'l1', kind: 'item', description: 'Panel', detail: '', quantity: 1, unit: 'ud', unitPriceCents: 1000 }] as never }),
  ...meta(id), number: null, ...extra, design: { ...design, ...extra.design },
}) as never;
const context = { scope, serverUrl, user: { id: 'u', name: 'U', email: 'u@example.invalid', organizationId: org } };
const run = (orgLibrary: never, localLibrary: never, quotations: never[], extra: object = {}) =>
  importLocalWorkspace({ ...emptyWorkspace(), quotationLibrary: orgLibrary }, { quotations, quotationLibrary: localLibrary }, { ...context, ...extra }).workspace;
const signs = (out: ReturnType<typeof run>, at = 0) => printedSignature(out.quotations[at], out.quotationLibrary.signatures.items);

// ── 1. Firma: mismo id en Electsun con otro contenido (borrador que la elige, borrador que usa la predeterminada, emitida).
const local = signer('f-1', 'Ana Local', { isDefault: true });
for (const [why, extra] of [
  ['elegida', { design: { showSignature: true, signatureId: 'f-1' } }],
  ['predeterminada', { design: { showSignature: true } }],
  ['emitida', { status: 'issued', design: { showSignature: true, signature: { name: 'Ana Local', role: 'Ventas', image: png } } }],
] as const) {
  for (const theirs of [signer('f-1', 'Otra Persona', { version: 3 }), signer('f-1', 'Ana Local', { image: other }), signer('f-1', 'Ana Local', { role: 'Gerente' })]) {
    const out = run(library([theirs]), library([local]), [quotation('q', extra)]);
    assert.deepEqual(signs(out), { name: 'Ana Local', role: 'Ventas', image: png }, why);
    const { items, changes } = out.quotationLibrary.signatures;
    assert.equal(items.find((item) => item.id === 'f-1'), theirs, 'la de Electsun no se toca');
    assert.equal(items.length, 2);
    const copy = items.find((item) => item.id !== 'f-1')!;
    assert.ok(changes[copy.id] && !copy.isDefault && copy.id.length <= 64, 'la copia queda por subir');
    // Determinista, y repetirla (otra cotización, otro equipo) reutiliza la copia.
    assert.equal(run(library([theirs]), library([local]), [quotation('q', extra)]).quotationLibrary.signatures.items[1].id, copy.id);
    const again = run(library(items), library([local]), [quotation('q2', extra)]);
    assert.deepEqual([again.quotationLibrary.signatures.items.length, again.quotations[0].design.signatureId], [2, copy.id]);
  }
}
// Idéntica: se reutiliza, también si Electsun guarda la imagen por su referencia o la marca como predeterminada.
for (const same of [signer('f-1', 'Ana Local'), signer('f-1', 'Ana Local', { image: assetRef(hash(png)), isDefault: true, version: 4, updatedAt: '2026-12-01T00:00:00.000Z' })]) {
  const out = run(library([same]), library([local]), [quotation('q', { design: { showSignature: true, signatureId: 'f-1' } })]);
  assert.deepEqual([out.quotationLibrary.signatures.items, out.quotations[0].design.signatureId], [[same], 'f-1']);
}
// Ya importada desde aquí y editada después en Electsun: no se duplica si nadie la usa; si una cotización la imprimía, sí.
assert.equal(run(library([signer('f-1', 'Editada')]), library([local]), [], { importedIds: ['f-1'] }).quotationLibrary.signatures.items.length, 1);
assert.equal(signs(run(library([signer('f-1', 'Editada')]), library([local]), [quotation('q', { design: { showSignature: true } })], { importedIds: ['f-1'] }))?.name, 'Ana Local');

// ── 2. Sello: el local con el mismo id se conserva aparte y la cotización con emisor propio imprime el suyo, no el de Electsun.
const stamped = { design: { showStamp: true, showSignature: false } };
const clash = run(library([seal('s-1', other)]), library([seal('s-1', png)]), [quotation('q', stamped)]);
assert.deepEqual(clash.quotationLibrary.signatures.items.map((item) => [item.image, item.isDefault]), [[other, true], [png, false]]);
const stampOf = (out: ReturnType<typeof run>, issuerSeal: string | null = null) => printedStamp(out.quotations[0], out.quotationLibrary.signatures.items, issuerSeal);
assert.equal(stampOf(clash), png);
// Emitida con su copia fija (esté o no en la biblioteca), borrador con sello elegido, y sello del membrete local.
const issued = { status: 'issued', design: { showStamp: true, showSignature: false, stampImage: png } };
const letterhead = { companies: [{ id: 'co', name: ownIssuer.name, signatureSealBase64: png }] } as never;
const local1 = library([seal('s-1', png, { isDefault: false }), seal('s-2', other)]);
for (const [why, shelf, extra, rest] of [
  ['emitida, sello aún en la biblioteca', local1, issued, {}],
  ['emitida, sello ya borrado', library([]), issued, {}],
  ['borrador con sello elegido', local1, { design: { ...stamped.design, stampId: 's-1' } }, {}],
  ['borrador con el del membrete', library([]), stamped, letterhead],
  ['emitida con el del membrete', library([]), { status: 'issued', design: stamped.design }, letterhead],
] as const) for (const theirs of [[], [seal('s-electsun', other)], [seal('s-1', other)]]) {
  const bring = (orgLibrary: never) => importLocalWorkspace({ ...emptyWorkspace(), quotationLibrary: orgLibrary }, { quotations: [quotation('q', extra)], quotationLibrary: shelf, ...(rest as object) }, context).workspace;
  const out = bring(library(theirs));
  assert.equal(stampOf(out), png, why);
  assert.deepEqual(out.quotationLibrary.signatures.items.filter((item) => item.isDefault), theirs, `${why}: no desplaza al de Electsun`);
  // Al emitirla se fija el mismo, y repetir la importación no añade otro.
  assert.equal(freezePrintedDesign(out.quotations[0].design, out.quotationLibrary.signatures.items).stampImage, png, why);
  const { items } = out.quotationLibrary.signatures;
  assert.equal(bring(library(items)).quotationLibrary.signatures.items.length, items.length, why);
  // Si luego se borra su sello, tampoco estrena el de otro emisor.
  assert.equal(printedStamp(out.quotations[0], theirs, null), null, why);
}
// El mismo sello ya en Electsun con otro id: es ese, sin copia.
const twin = run(library([seal('s-electsun', png)]), library([]), [quotation('q', issued)]);
assert.deepEqual([twin.quotationLibrary.signatures.items.length, twin.quotations[0].design.stampId, stampOf(twin)], [1, 's-electsun', png]);
const sameSeal = run(library([seal('s-1', assetRef(hash(png)))]), library([seal('s-1', png)]), [quotation('q', stamped)]);
assert.equal(sameSeal.quotationLibrary.signatures.items.length, 1);
assert.equal(printedStamp(sameSeal.quotations[0], sameSeal.quotationLibrary.signatures.items, null), assetRef(hash(png)), 'es el mismo sello, guardado por su referencia');

// ── 3. Plantilla: igual; la cotización apunta a la suya, y la plantilla copiada a la firma copiada.
const mine = template('t-1', 'Mi plantilla', { design: { ...design, accent: '#1f3fb4', signatureId: 'f-1' } });
const templated = { design: { showSignature: true, signatureId: 'f-1', templateId: 't-1' } };
const both = run(library([signer('f-1', 'Otra Persona')], [template('t-1', 'Mi plantilla')]), library([local], [mine]), [quotation('q', templated)]);
const copied = both.quotationLibrary.templates.items.find((item) => item.id !== 't-1')!;
assert.equal(both.quotationLibrary.templates.items.length, 2);
assert.deepEqual([both.quotations[0].design.templateId, copied.design.accent], [copied.id, '#1f3fb4']);
assert.equal(both.quotationLibrary.signatures.items.find((item) => item.id === copied.design.signatureId)?.name, 'Ana Local');
assert.ok(both.quotationLibrary.templates.changes[copied.id]);
const sameTemplate = run(library([local], [{ ...mine, isDefault: true, version: 7 }]), library([local], [mine]), [quotation('q', templated)]);
assert.deepEqual([sameTemplate.quotationLibrary.templates.items.length, sameTemplate.quotations[0].design.templateId], [1, 't-1']);
// Borrada en Electsun: no vuelve, como siempre.
assert.deepEqual(run(library([], [], ['f-1']), library([local]), [quotation('q', { design: { showSignature: true } })]).quotationLibrary.signatures.items, []);

// ── 4. La copia `.json` lleva las firmas, el sello y las plantillas que usan sus cotizaciones, y solo esas.
const initial = { ...store.getState() };
const signIn = (extra: object = {}) => {
  store.setState(initial, true);
  store.setState({ ...emptyWorkspace(), workspaceScope: scope, syncSettings: { serverUrl, authToken: null, currentUser: { ...context.user, role: 'EDITOR' }, autoSyncEnabled: false, lastSyncTimestamp: null }, ...extra } as never);
};
const file = (workspace: object) => JSON.parse(JSON.stringify(localBackupPayload(localWorkspaceBackup({ ...store.getState(), workspaceScope: 'local', ...emptyWorkspace(), ...workspace } as never), stamp)));
const shelf = library([local, signer('f-2', 'Elegida'), signer('f-3', 'De la plantilla'), signer('f-sin-uso', 'Nadie'), seal('s-1', png), seal('s-viejo', other, { isDefault: false })], [template('t-1', 'Mi plantilla', { design: { ...design, signatureId: 'f-3' } }), template('t-sin-uso', 'Otra')]);
const seals = () => Object.fromEntries(store.getState().quotations.map((item) => [item.id, printedStamp(item, store.getState().quotationLibrary.signatures.items, null)]));
const drafts = [
  quotation('q-elegida', { design: { showSignature: true, signatureId: 'f-2', templateId: 't-1' } }), quotation('q-predeterminada', { design: { showSignature: true } }),
  quotation('q-sin-firma', { design: { showSignature: false } }), quotation('q-sello', stamped),
];
const backup = file({ quotations: drafts, quotationLibrary: shelf });
assert.deepEqual([backup.signatures.map((item: { id: string }) => item.id).sort(), backup.templates.map((item: { id: string }) => item.id)], [['f-1', 'f-2', 'f-3', 's-1'], ['t-1']]);
signIn();
const printsBefore = { 'q-elegida': png, 'q-predeterminada': png, 'q-sin-firma': png, 'q-sello': png };
const restored = store.getState().importProjectsFromJSON(backup);
assert.equal(restored.success, true, restored.message);
const printed = () => Object.fromEntries(store.getState().quotations.map((item) => [item.id, printedSignature(item, store.getState().quotationLibrary.signatures.items)?.name]));
assert.deepEqual(printed(), { 'q-elegida': 'Elegida', 'q-predeterminada': 'Ana Local', 'q-sin-firma': undefined, 'q-sello': undefined });
assert.deepEqual(seals(), printsBefore, 'el sello que imprimía, aunque aquí no sea el predeterminado');
const shelfNow = () => store.getState().quotationLibrary;
assert.deepEqual(shelfNow().signatures.items.map((item) => [item.id, item.isDefault]).sort(), [['f-1', false], ['f-2', false], ['f-3', false], ['s-1', false]], 'ninguna desplaza a las predeterminadas');
assert.ok(Object.keys(shelfNow().signatures.changes).length === 4 && shelfNow().templates.changes['t-1'], 'quedan por subir');
assert.equal(store.getState().quotations.find((item) => item.id === 'q-elegida')!.design.templateId, 't-1');
// Repetirla con todo ya aquí no añade nada, aunque la firma se haya editado o borrado después.
store.setState((s) => ({ quotationLibrary: { ...s.quotationLibrary, signatures: { ...s.quotationLibrary.signatures, items: s.quotationLibrary.signatures.items.filter((item) => item.id !== 'f-3').map((item) => (item.id === 'f-1' ? { ...item, name: 'Editada' } : item)) } } }));
store.getState().importProjectsFromJSON(backup);
assert.deepEqual([store.getState().quotations.length, shelfNow().signatures.items.length], [4, 3]);
// Electsun tiene otra firma con ese id, y su predeterminada: la restaurada sigue imprimiendo la suya.
signIn({ quotationLibrary: library([signer('f-1', 'Otra Persona', { isDefault: true }), seal('s-1', other)]) });
store.getState().importProjectsFromJSON(backup);
assert.deepEqual(seals(), printsBefore);
assert.deepEqual(shelfNow().signatures.items.filter((item) => item.kind === 'stamp' && item.isDefault).map((item) => item.image), [other], 'el predeterminado de Electsun sigue siendo el suyo');
assert.deepEqual(printed(), { 'q-elegida': 'Elegida', 'q-predeterminada': 'Ana Local', 'q-sin-firma': undefined, 'q-sello': undefined });

// Emitidas con el sello fijado (aunque ya no esté en la biblioteca) y cotizaciones que imprimían el del membrete: igual.
for (const orgLibrary of [library([]), library([seal('s-electsun', other)])]) {
  signIn({ quotationLibrary: orgLibrary });
  const made = file({
    quotations: [quotation('q-emitida', issued), quotation('q-membrete', stamped), quotation('q-membrete-emitida', { status: 'issued', design: stamped.design }), quotation('q-sin-sello', { design: { showStamp: false } })],
    quotationLibrary: library([]), ...(letterhead as object),
  });
  store.getState().importProjectsFromJSON(made);
  assert.deepEqual(seals(), { 'q-emitida': png, 'q-membrete': png, 'q-membrete-emitida': png, 'q-sin-sello': null });
}

// ── 5. Archivos anteriores (sin biblioteca) y archivos que no son de fiar.
signIn({ quotationLibrary: library([signer('f-9', 'De Electsun', { isDefault: true })]) });
const { signatures: _signatures, templates: _templates, ...older } = backup;
assert.equal(store.getState().importProjectsFromJSON(older).success, true);
assert.ok(Object.values(printed()).every((name) => name === undefined), 'sin la firma en el archivo no se estrena la de otra persona');
assert.equal(shelfNow().signatures.items.length, 1);
signIn();
assert.equal(store.getState().importProjectsFromJSON({ ...backup, signatures: [null, 7, { id: 'f-1', kind: 'signature', name: 'X', image: 'javascript:1' }, { ...signer('f-2', 'Elegida'), version: 9, createdById: 'otro' }], templates: 'no' }).success, true);
assert.equal(printed()['q-elegida'], 'Elegida');
assert.deepEqual(shelfNow().signatures.items.map((item) => [item.id, item.version, item.createdById]), [['f-2', 0, 'u']]);

store.setState(initial, true);
console.log('OK testLocalImportLibrary');
process.exit(0);
