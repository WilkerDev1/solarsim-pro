import assert from 'node:assert/strict';
import { proposalPdfFileName } from '../components/pdf/export/exportProposalPdf';
import { useSimulationStore } from '../store/useSimulationStore';

// Los nombres de descarga conservan espacios, acentos y ñ (antes: «Ing__Rodrigo_Bornia_D_az»).
assert.equal(proposalPdfFileName('Ing. Rodrigo Bornia Díaz'), 'Propuesta SolarSim - Ing. Rodrigo Bornia Díaz.pdf');
assert.equal(proposalPdfFileName('Peña Núñez & Agüero'), 'Propuesta SolarSim - Peña Núñez & Agüero.pdf');
assert.equal(proposalPdfFileName('Juan Pérez & Cía.'), 'Propuesta SolarSim - Juan Pérez & Cía.pdf');
for (const empty of [undefined, '', '   ', '???', '...']) assert.equal(proposalPdfFileName(empty), 'Propuesta SolarSim - Cliente.pdf');
// NFD (macOS) sale compuesto.
assert.equal(proposalPdfFileName('Peña'.normalize('NFD')), 'Propuesta SolarSim - Peña.pdf'.normalize('NFC'));

const { safeFileName } = await import('../../shared/fileName');
assert.equal(safeFileName('a/b\\c:d|e*f?g"h<i>j', 'pdf'), 'a-b-c-d-efghij.pdf');
assert.equal(safeFileName('uno\u0000\n\tdos\u007f  tres ‮', 'pdf'), 'uno dos tres.pdf');
assert.equal(safeFileName('../../etc', 'pdf'), '-..-etc.pdf');
for (const reserved of ['CON', 'nul', 'COM1', 'lpt9', 'aux.txt']) assert.equal(safeFileName(reserved, 'pdf'), `_${reserved}.pdf`);
assert.equal(safeFileName('Consuelo', 'pdf'), 'Consuelo.pdf');
for (const long of ['ñ'.repeat(500), '😀'.repeat(500), `${'x'.repeat(179)}. . fin`]) {
  const name = safeFileName(long, 'pdf');
  assert.ok(new TextEncoder().encode(name).length <= 200, 'cabe en el límite de 255 bytes de Linux');
  assert.ok(!/[. ]\.pdf$/.test(name) && !/\p{Surrogate}/u.test(name));
}

// La exportación .json de la propuesta usa el mismo saneador.
const store = useSimulationStore;
store.getState().createNewProject('Ing. Peña Núñez');
const project = store.getState().getActiveProject();
const link = { href: '', download: '', click() {} };
const globals = globalThis as unknown as { document?: unknown };
const previous = globals.document;
globals.document = { createElement: () => link, body: { appendChild() {}, removeChild() {} } };
try {
  store.getState().exportProjectAsJSON(project.id);
} finally {
  globals.document = previous;
}
assert.equal(link.download, `SolarSim - Ing. Peña Núñez - ${project.client.projectId || 'SP-2026'}.json`);
console.log('Nombres de descarga: espacios, acentos y ñ conservados; solo se quita lo inválido.');
process.exit(0);
