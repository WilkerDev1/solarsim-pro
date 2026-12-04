// Contraste WCAG de los tokens del shell móvil (`--ms-*`, claro y oscuro, index.css) y del asistente (`--chat-*`, claro y
// oscuro, chat.css), que son los mismos en las tres superficies (web móvil, web de escritorio y Electron): texto ≥ 4.5:1,
// componentes de interfaz ≥ 3:1 y texto de conversación ≥ 7:1 (AAA). Lee los valores del CSS.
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
  // Tinta (obsidiana en claro, marfil en oscuro): botón «Chat», destino actual del cajón e interruptor.
  ['--ms-on-ink', '--ms-ink', AAA], ['--ms-ink', '--ms-surface', AAA], ['--ms-ink', '--ms-raised', UI],
  // Acento coral como texto y sobre su fondo suave; verde verificado, ámbar pendiente y peligro.
  ['--ms-on-accent', '--ms-accent', TEXT], ['--ms-accent-ink', '--ms-accent-soft', TEXT], ['--ms-accent', '--ms-surface', TEXT],
  ['--ms-solar', '--ms-surface', TEXT], ['--ms-solar', '--ms-solar-soft', TEXT], ['--ms-danger', '--ms-surface', TEXT],
  ['--ms-ok', '--ms-surface', TEXT], ['--ms-warn', '--ms-surface', TEXT], ['--ms-ok', '--ms-bg', TEXT], ['--ms-warn', '--ms-bg', TEXT],
  // Componentes de interfaz: borde de controles, punto vivo, insignia y anillo de foco.
  ['--ms-control-border', '--ms-surface', UI], ['--ms-control-border', '--ms-raised', UI], ['--ms-control-border', '--ms-bg', UI],
  ['--ms-live', '--ms-surface', UI], ['--ms-live', '--ms-bg', UI], ['--ms-accent', '--ms-raised', UI],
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

// ── Asistente en las tres superficies (portada, conversación, tarjetas, modo voz): claro y oscuro ────────────────────────
const chatCss = read('../features/assistant/chat.css');
const assistantLight = tokens(chatCss, '.assistant-widget', '--chat-bg');
const assistantDark = { ...assistantLight, ...tokens(chatCss, '.dark .assistant-widget', '--chat-bg') };
const assistantPairs: [string, string, number][] = [
  // Texto de conversación: AAA sobre el lienzo, las tarjetas, lo elevado; la burbuja del usuario con su propio texto.
  ['--chat-text', '--chat-bg', AAA], ['--chat-text', '--chat-panel', AAA], ['--chat-text', '--chat-raised', AAA], ['--chat-user-text', '--chat-user', AAA],
  ['--chat-muted', '--chat-bg', TEXT], ['--chat-muted', '--chat-panel', TEXT], ['--chat-muted', '--chat-raised', TEXT],
  // Tinta: enviar, botones primarios de las tarjetas e insignias.
  ['--chat-on-ink', '--chat-ink', AAA], ['--chat-ink', '--chat-panel', AAA],
  // Coral como texto (marcadores, iconos) y como punto vivo, orbe y progreso.
  ['--chat-ember-ink', '--chat-bg', TEXT], ['--chat-ember-ink', '--chat-panel', TEXT], ['--chat-solar', '--chat-panel', TEXT],
  ['--chat-ember', '--chat-panel', UI], ['--chat-ember', '--chat-bg', UI], ['--chat-ember', '--chat-raised', UI],
  // Verificado (esmeralda), pendiente (ámbar) y avisos.
  ['--chat-green', '--chat-panel', TEXT], ['--chat-green', '--chat-bg', TEXT], ['--chat-green', '--chat-green-soft', TEXT], ['--chat-green-ink', '--chat-green', TEXT],
  ['--chat-warn', '--chat-panel', UI], ['--chat-warn-text', '--chat-panel', TEXT], ['--chat-warn-text', '--chat-warn-bg', AAA],
  ['--chat-block-text', '--chat-block-bg', AAA], ['--chat-block-text', '--chat-panel', TEXT], ['--chat-info-text', '--chat-info-bg', AAA],
  // Interfaz: bordes de controles y tarjetas deshabilitadas.
  ['--chat-control-border', '--chat-bg', UI], ['--chat-control-border', '--chat-panel', UI],
  // Anillo de foco por teclado en todas las superficies (menú, tarjetas, detalle de revisión, conversación).
  ['--chat-focus', '--chat-bg', UI], ['--chat-focus', '--chat-panel', UI], ['--chat-focus', '--chat-raised', UI],
];
check('asistente claro', assistantLight, assistantPairs);
check('asistente oscuro', assistantDark, assistantPairs);
assert.ok(luminance(assistantLight['--chat-bg']) > 0.8 && luminance(assistantDark['--chat-bg']) < 0.02, 'lienzo alabastro en claro y obsidiana en oscuro');
// La paleta del agente coincide con la del cromo móvil: el lienzo, la superficie y la tinta son los mismos.
for (const [chat, ms] of [['--chat-bg', '--ms-bg'], ['--chat-panel', '--ms-surface'], ['--chat-raised', '--ms-raised'], ['--chat-ink', '--ms-ink'], ['--chat-ember', '--ms-live']] as const) {
  assert.equal(assistantLight[chat], light[ms], `claro: ${chat} = ${ms}`);
  assert.equal(assistantDark[chat], dark[ms], `oscuro: ${chat} = ${ms}`);
}
// Los filetes decorativos no son controles: basta con que se distingan del fondo.
for (const theme of [assistantLight, assistantDark]) assert.ok(contrast(theme['--chat-border'], theme['--chat-bg']) > 1.1);

// Dos temas de verdad: cada color del asistente cambia en oscuro.
for (const name of Object.keys(assistantLight)) assert.notEqual(assistantDark[name], assistantLight[name], `${name} tiene valor propio en oscuro`);
// El azul marino de antes ya no existe en ninguna superficie.
assert.ok(!/#121b28|#192536|#18212d/i.test(chatCss), 'sin el panel azul marino');
// El menú del asistente nunca quita el foco visible (`outline: none`) a sus opciones.
assert.match(chatCss, /\.assistant-menu-list button:focus-visible \{[^}]*outline: 2px solid var\(--chat-focus\); outline-offset: -2px;/);
assert.ok(!/\.assistant-menu-list button:focus-visible \{[^}]*outline: none/.test(chatCss), 'sin outline: none en el menú');
const mobileCss = read('../features/assistant/mobileAgent.css');
const panelsCss = read('../features/assistant/agentPanels.css');
assert.ok(!/--chat-[\w-]+:/.test(mobileCss + panelsCss), 'los tokens del asistente viven solo en chat.css (los mismos en todas las superficies)');
assert.ok(!/data-shell='mobile'/.test(chatCss + panelsCss), 'el shell móvil solo cambia la presentación, en mobileAgent.css');

// ── Sin colores sueltos: el cromo, el agente móvil y las animaciones solo usan tokens ─────────────────────────────────────
const shellRules = index.slice(index.indexOf("[data-shell='mobile'] {"), index.indexOf('@media print {\n  /* La escala'));
assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(shellRules), 'el cromo móvil solo usa tokens --ms-*');
const chatRules = chatCss.slice(chatCss.indexOf('/* ── Marco'));
assert.ok(chatRules.length > 1000 && !/#[0-9a-fA-F]{3,8}\b/.test(chatRules), 'la conversación solo usa tokens --chat-*');
assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(panelsCss), 'portada, tarjetas y modo voz solo usan tokens --chat-*');
assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(mobileCss), 'la presentación móvil solo usa tokens --chat-*');
const animations = read('../features/assistant/components/aiStateAnimations.css');
assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(animations), 'las animaciones de estado solo usan tokens');
assert.match(animations, /--aia-color: var\(--chat-ember/, 'el color de las animaciones sale del acento del agente');
assert.match(animations, /@media \(prefers-reduced-motion: reduce\)/);
// Superficies del navegador tematizadas en el shell móvil.
for (const piece of ['::selection', 'caret-color: var(--ms-accent)', 'scrollbar-color: var(--ms-control-border)', 'outline: 2px solid var(--ms-focus)', 'color-scheme: dark', 'accent-color: var(--ms-accent)'])
  assert.ok(shellRules.includes(piece), piece);

console.log('testMobileContrast: OK');
