// Las notas de la versión se pintan con formato (títulos, listas, negritas), vengan en Markdown o en HTML, y nunca como HTML crudo.
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReleaseNotes, releaseNotesMarkdown } from '../features/updates/releaseNotes';

const markdown = '# SolarSim Pro 2.13.0\n\nHistorial **por proveedor**.\n\n## Historial de precios\n\n- Una **gráfica** nueva.\n- **Filtros**:\n  - periodo;\n  - moneda.\n';
assert.equal(releaseNotesMarkdown(markdown), markdown.trim(), 'el Markdown pasa tal cual');
const html = renderToStaticMarkup(React.createElement(ReleaseNotes, { notes: markdown, version: '2.13.0' }));
assert.doesNotMatch(html, /SolarSim Pro 2\.13\.0/, 'el título con la versión no se repite');
assert.doesNotMatch(html, /\*\*|## |^- /m, 'sin marcas de Markdown en bruto');
assert.match(html, /<h5[^>]*>Historial de precios<\/h5>/);
assert.match(html, /<p>Historial <strong[^>]*>por proveedor<\/strong>\.<\/p>/);
assert.equal(html.match(/<li>/g)?.length, 4, 'cada viñeta (también las anidadas) es un elemento de lista');
assert.match(renderToStaticMarkup(React.createElement(ReleaseNotes, { notes: markdown })), /SolarSim Pro 2\.13\.0/, 'sin versión, el título se conserva');

// HTML de electron-updater: a Markdown, y lo demás (scripts, enlaces, atributos) se descarta.
const fromHtml = releaseNotesMarkdown('<h2>Novedades</h2>\n<p>Precio <strong>genérico</strong> &amp; ofertas.<br>Otra línea</p><ul><li>Uno <code>x</code></li><li><a href="https://x.invalid" onclick="evil()">Dos</a></li></ul><script>alert(1)</script>');
assert.equal(fromHtml, '## Novedades\n\nPrecio **genérico** & ofertas.\nOtra línea\n\n- Uno `x`\n- Dos');
const rendered = renderToStaticMarkup(React.createElement(ReleaseNotes, { notes: '<p>Hola <img src=x onerror="evil()"> <b>mundo</b></p>' }));
assert.doesNotMatch(rendered, /<img|onerror|<script/, 'nunca HTML de las notas');
assert.match(rendered, /Hola\s+<strong[^>]*>mundo<\/strong>/);
assert.equal(releaseNotesMarkdown('Texto con a < b y c > d'), 'Texto con a < b y c > d', 'un texto con < no es HTML');

console.log('testReleaseNotes: ok');
