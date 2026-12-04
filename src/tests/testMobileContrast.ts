// Contraste WCAG de los tokens del shell móvil (`--ms-*`, claro y oscuro, index.css) y de la conversación (`--chat-*`,
// chat.css): texto ≥ 4.5:1, componentes de interfaz ≥ 3:1 y texto de conversación ≥ 7:1 (AAA). Lee los valores del CSS.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8');

/** Tokens `--nombre: #hex` del primer bloque que empieza con `selector {` y declara `marker`. */
function tokens(css: string, selector: string, marker: string): Record<string, string> {
  const blocks = [...css.matchAll(new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`, 'g'))].map((m) => m[1]).filter((body) => body.includes(marker));
  assert.ok(blocks.length > 0, `bloque ${selector} con ${marker}`);
  return Object.fromEntries(blocks.flatMap((body) => [...body.matchAll(/(--[\w-]+):\s*(#[0-9a-fA-F]{6})\b/g)].map((m) => [m[1], m[2].toLowerCase()])));
}

const channel = (value: number) => { const c = value / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => channel(parseInt(hex.slice(i, i + 2), 16)));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
// La fórmula, contra valores conocidos.
assert.equal(Math.round(contrast('#000000', '#ffffff')), 21);
assert.equal(contrast('#777777', '#ffffff').toFixed(2), '4.48');

const TEXT = 4.5;
const UI = 3;
const AAA = 7;
function check(theme: string, t: Record<string, string>, pairs: [fg: string, bg: string, min: number][]) {
  for (const [fg, bg, min] of pairs) {
    assert.ok(t[fg] && t[bg], `${theme}: faltan ${fg} o ${bg}`);
    const ratio = contrast(t[fg], t[bg]);
    assert.ok(ratio >= min, `${theme}: ${fg} (${t[fg]}) sobre ${bg} (${t[bg]}) = ${ratio.toFixed(2)}:1, mínimo ${min}:1`);
  }
}

// ── Cromo del shell móvil: barra superior, cajón y hojas plegables ───────────────────────────────────────────────────────
const index = read('../index.css');
const shellPairs: [string, string, number][] = [
  // Texto principal y secundario sobre cada capa tonal.
  ['--ms-text', '--ms-bg', AAA], ['--ms-text', '--ms-surface', AAA], ['--ms-text', '--ms-raised', AAA],
  ['--ms-muted', '--ms-bg', TEXT], ['--ms-muted', '--ms-surface', TEXT], ['--ms-muted', '--ms-raised', TEXT],
  // Acción principal (verde esmeralda): el botón «Chat» activo y el destino actual del cajón.
  ['--ms-on-accent', '--ms-accent', TEXT], ['--ms-accent-ink', '--ms-accent-soft', TEXT], ['--ms-accent', '--ms-surface', TEXT],
  // Ámbar solar (energía) y peligro, como texto.
  ['--ms-solar', '--ms-surface', TEXT], ['--ms-solar', '--ms-solar-soft', TEXT], ['--ms-danger', '--ms-surface', TEXT],
  // Componentes de interfaz: borde de controles, interruptor, insignia y anillo de foco.
  ['--ms-control-border', '--ms-surface', UI], ['--ms-control-border', '--ms-raised', UI], ['--ms-control-border', '--ms-bg', UI],
  ['--ms-accent', '--ms-raised', UI], ['--ms-solar', '--ms-surface', UI],
  ['--ms-focus', '--ms-surface', UI], ['--ms-focus', '--ms-bg', UI], ['--ms-focus', '--ms-raised', UI],
];
const light = tokens(index, ':root', '--ms-bg');
const dark = { ...light, ...tokens(index, '.dark', '--ms-bg') };
check('shell claro', light, shellPairs);
check('shell oscuro', dark, shellPairs);
// Son dos temas de verdad: cada token de color cambia en oscuro, y el lienzo se invierte.
for (const name of Object.keys(light).filter((key) => key.startsWith('--ms-'))) assert.notEqual(dark[name], light[name], `${name} tiene valor propio en oscuro`);
assert.ok(luminance(light['--ms-bg']) > 0.8 && luminance(dark['--ms-bg']) < 0.02);
// Capas tonales: lienzo, superficie y elevado son tres tonos distintos en cada tema.
for (const theme of [light, dark]) assert.equal(new Set([theme['--ms-bg'], theme['--ms-surface'], theme['--ms-raised']]).size, 3);

// ── Conversación a pantalla completa y portada (azul marino en ambos temas) ──────────────────────────────────────────────
const chatCss = read('../features/assistant/chat.css');
const chat = { ...tokens(chatCss, '.assistant-widget', '--chat-bg'), ...tokens(chatCss, '.assistant-widget', '--chat-solar') };
check('chat', chat, [
  // Texto de conversación: AAA sobre el fondo, el panel, lo elevado y la burbuja del usuario.
  ['--chat-text', '--chat-bg', AAA], ['--chat-text', '--chat-panel', AAA], ['--chat-text', '--chat-raised', AAA], ['--chat-text', '--chat-user', AAA],
  ['--chat-muted', '--chat-bg', AAA], ['--chat-muted', '--chat-panel', AAA],
  // Avisos dentro de la conversación.
  ['--chat-block-text', '--chat-block-bg', AAA], ['--chat-warn-text', '--chat-warn-bg', AAA], ['--chat-info-text', '--chat-info-bg', AAA],
  // Acción principal (Enviar) y acentos de la portada como texto.
  ['--chat-green-ink', '--chat-green', TEXT], ['--chat-green', '--chat-bg', TEXT], ['--chat-green', '--chat-panel', TEXT],
  ['--chat-solar', '--chat-panel', TEXT], ['--chat-warn-text', '--chat-panel', TEXT],
  // Interfaz: bordes de píldoras y controles, y el anillo de foco verde.
  ['--chat-control-border', '--chat-bg', UI], ['--chat-control-border', '--chat-panel', UI], ['--chat-green', '--chat-raised', UI],
]);
// El filete decorativo entre filas no es un control: basta con que se distinga del fondo.
assert.ok(contrast(chat['--chat-hairline'], chat['--chat-bg']) > 1.3);
// Los estilos del shell usan los tokens, no colores sueltos: ningún hex en las reglas del cromo móvil ni de la portada.
const shellRules = index.slice(index.indexOf("[data-shell='mobile'] {"), index.indexOf('@media print {\n  /* La escala'));
assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(shellRules), 'el cromo móvil solo usa tokens --ms-*');
assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(chatCss.slice(chatCss.indexOf('.assistant-home {'))), 'la portada solo usa tokens --chat-*');
// Superficies del navegador tematizadas en el shell móvil.
for (const piece of ['::selection', 'caret-color: var(--ms-accent)', 'scrollbar-color: var(--ms-control-border)', 'outline: 2px solid var(--ms-focus)', 'color-scheme: dark', 'accent-color: var(--ms-accent)'])
  assert.ok(shellRules.includes(piece), piece);

console.log('testMobileContrast: OK');
