// Reparto de la dirección al pie del PDF con un medidor fijo (cada letra, media altura). La hoja real: e2e/10-pdf-footer-address.
import assert from 'node:assert/strict';
import { coverAddressLines, footerAddressLines } from '../components/pdf/footerAddress';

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
// Un número de página reescrito muy largo reduce el sitio, nunca por debajo del mínimo.
assert.ok(footer(words(60), 'x'.repeat(400)).every((line) => line.length <= 24));

// Portada: el primer tramo, a la derecha del contacto.
const contact = ['809-111-2222', 'web.example', '@qa'];
assert.deepEqual(coverAddressLines('Calle Uno #1, Plaza Dos | Local 3', contact, measure), ['Calle Uno #1, Plaza Dos ']);
const cover = coverAddressLines(words(60), contact, measure);
assert.ok(cover.length === 2 && cover[1].endsWith('…'));
assert.ok(cover.every((line) => measure(line, 11) <= 770 - 4 * 30 - 2 * 20 - measure(contact.join(''), 11) - 16));
console.log('testFooterAddress: OK');
