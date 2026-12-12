// Reparto de la dirección al pie del PDF con un medidor fijo (cada letra, media altura). La hoja real: e2e/10-pdf-footer-address.
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PDFFooter } from '../components/pdf/PDFFooter';
import { EnsureDocumentEditor } from '../components/pdf/editor/DocumentEditorContext';
import { coverAddressLines, footerAddressLines } from '../components/pdf/footerAddress';
import { PDFCoverPage } from '../components/pdf/pages/PDFCoverPage';
import { PDF_COLOR_THEMES } from '../constants/pdfThemes';
import { calculateProjectFinancialSummary } from '../engine/financeEngine';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';

const measure = (text: string, size: number) => Array.from(text).length * size / 2;
const footer = (address: string, counter = 'Página 2 de 8') => footerAddressLines(address, counter, measure);
// 770 de ancho − 16 de hueco − 65 del número = 689 px: 137 letras de 5 px.
const exact = 'a'.repeat(137);
assert.deepEqual(footer(exact), [exact]);
assert.equal(footer(`${exact}b`).length, 2);
assert.deepEqual(footer(''), ['']);
assert.deepEqual(footer('Uno  |  dos '), ['Uno  |  dos '], 'lo que cabe no se toca');

// En dos líneas, 658 px (131 letras) sea cual sea la página; se corta por palabras.
const words = (count: number) => Array.from({ length: count }, (_, i) => `palabra${i % 10}`).join(' ');
const two = footer(words(20));
assert.equal(two.join(' '), words(20), 'si cabe en dos líneas no se pierde nada');
assert.ok(two.length === 2 && two.every((line) => line.length <= 131));
const cut = footer(words(60));
assert.equal(cut.length, 2);
assert.match(cut[1], /palabra\d…$/);
assert.ok(cut.every((line) => line.length <= 131) && words(60).startsWith(cut.join(' ').slice(0, -1)));
assert.deepEqual(footer(words(60), 'Página 10 de 12'), cut, 'mismo corte en todas las páginas');
// Una palabra más ancha que la línea se parte; los signos sueltos no quedan antes de «…».
assert.deepEqual(footer('W'.repeat(300)), ['W'.repeat(131), `${'W'.repeat(130)}…`]);
assert.match(footer(`${words(25)} | ${words(3)}, | ${words(30)}`)[1], /[^\s,|]…$/);
// Saltos de línea y espacios repetidos no llegan a las líneas: se reparten como espacios, con el mismo corte.
const broken = words(60).replace(/ (palabra[37])/g, '\n $1').replace(/ (palabra5)/g, ' \r\n\t$1');
assert.deepEqual(footer(broken), cut);
// Un número de página reescrito muy largo reduce el sitio, nunca por debajo del mínimo (120 px: 24 letras).
assert.deepEqual(footer(words(60), 'x'.repeat(400)), ['palabra0 palabra1', 'palabra2 palabra3…']);

// Portada: el primer tramo, a la derecha del contacto.
const contact = ['809-111-2222', 'web.example', '@qa'];
assert.deepEqual(coverAddressLines('Calle Uno #1, Plaza Dos | Local 3', contact, measure), ['Calle Uno #1, Plaza Dos ']);
const cover = coverAddressLines(words(60), contact, measure);
assert.ok(cover.length === 2 && cover[1].endsWith('…'));
assert.ok(cover.every((line) => measure(line, 11) <= 770 - 4 * 30 - 2 * 20 - measure(contact.join(''), 11) - 16));
// También con un contacto que no deja sitio: 120 px a 11 px son 21 letras.
assert.deepEqual(coverAddressLines(words(60), ['x'.repeat(200)], measure), ['palabra0 palabra1', 'palabra2 palabra3…']);

// ── Las hojas pintan ese reparto: cada línea en su `[data-footer-line]` ──────────────────────────────────────────────────
const LONG = 'Avenida Winston Churchill esquina Gustavo Mejía Ricart, Torre Empresarial, Piso 12, Suite 1204-B, Ensanche Piantini, Santo Domingo, Distrito Nacional, República Dominicana, código postal 10148, frente al parque central';
const sheet = (address: string, page: 'footer' | 'cover') => {
  const reference = structuredClone(BENCHMARK_PROJECT);
  const project = { ...reference, customization: { ...reference.customization!, companyFooterText: address } };
  const document = { project, summary: calculateProjectFinancialSummary(project), currentDateStr: '1 de enero de 2026' };
  const html = renderToStaticMarkup(page === 'cover' ? createElement(PDFCoverPage, { ...document, activeTheme: PDF_COLOR_THEMES[0] })
    : createElement(EnsureDocumentEditor, { ...document, children: createElement(PDFFooter, { pageNum: 2, totalPages: 8 }) }));
  return { html, lines: [...html.matchAll(/data-footer-line="true"[^>]*>([^<]*)</g)].map((match) => match[1]) };
};
for (const page of ['footer', 'cover'] as const) {
  const long = sheet(LONG, page);
  assert.equal(long.lines.length, 2, `${page}: la dirección larga va en dos líneas`);
  assert.ok(long.lines[0].startsWith('Avenida Winston') && LONG.startsWith(long.lines.join(' ').replace(/…$/, '')), `${page}: ${long.lines.join(' / ')}`);
  const short = sheet('Calle Uno #1', page);
  assert.ok(short.lines.length === 0 && short.html.includes('Calle Uno #1'), `${page}: la que cabe, en una`);
}
console.log('testFooterAddress: OK');
