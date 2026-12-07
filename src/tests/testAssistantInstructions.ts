// F3c: instrucciones del asistente en tres capas (plan «Instrucciones en tres capas»), compuestas por un constructor puro.
//  · Capa 1: los invariantes compartidos con los agentes externos = AGENT_RULES_ES tal cual, byte a byte, y el mismo prefijo
//    que recibe el servicio remoto (REMOTE_INSTRUCTIONS).
//  · Capa 2: guía de herramientas GENERADA de las declaraciones y del registro de campos: determinista y en orden estable
//    (el prefijo cacheable no cambia entre turnos), con instantánea dorada.
//  · Capa 3: la conducta del asistente de la app: proactivo, no se rinde, crea con valores por defecto y lo dice, supuestos
//    solo de una lista cerrada, nunca inventa precios, español y breve.
// Los agentes externos reciben solo la capa 1 mientras el contrato esté congelado (docs/AGENT_CONTRACT_FREEZE.md).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { AGENT_RULES_ES } from '../../shared/agentTools/rules';
import { REMOTE_INSTRUCTIONS } from '../../mcp-remote/src/protocol';
import { findAgentTool } from '../../shared/agentTools/definitions';
import { appAssistantToolDefinitions, APP_ASSISTANT_TOOLSET } from '../features/agentTools/appAssistant/definitions';
import {
  INSTRUCTION_LAYER_SEPARATOR, RULES_TOOL_ALIASES, appAssistantConductLayer, buildSystemInstruction, instructionLayers, sharedInvariantsLayer, toolGuideLayer,
} from '../features/agentTools/appAssistant/instructions';
import { ASSUMPTION_SOURCES, ASSUMPTION_SOURCE_LABELS } from '../features/agentTools/appAssistant/assumptions';
import { NEW_PROPOSAL_DEFAULTS } from '../domain/newProposal';
import { SIZING_ASSUMPTIONS } from '../domain/sizing';
import { PROJECT_FIELDS } from '../domain/projectFields';
import { DEFAULT_TARGET_MARGIN_PCT } from '../store/defaultSimulationSettings';
import { assertGolden } from './support/golden';

const goldenText = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

// ── 1. Capa 1: AGENT_RULES_ES sin tocar, la misma que reciben el MCP local y el remoto ─────────────────────────────────
assert.equal(sharedInvariantsLayer(), AGENT_RULES_ES, 'la capa 1 es AGENT_RULES_ES tal cual');
assert.equal(sharedInvariantsLayer(), goldenText('./golden/agent-rules-es.txt'), 'y coincide byte a byte con su copia dorada de F0');
assert.ok(REMOTE_INSTRUCTIONS.startsWith(`${sharedInvariantsLayer()} `), 'el remoto recibe la misma capa 1 como prefijo');
assert.ok(goldenText('../../mcp-remote/tests/golden/remote-instructions.txt').startsWith(`${sharedInvariantsLayer()} `), 'y su copia dorada también');
const app = buildSystemInstruction('app-assistant');
assert.ok(app.startsWith(`${AGENT_RULES_ES}${INSTRUCTION_LAYER_SEPARATOR}`), 'la instrucción de la app empieza por la capa 1 intacta');
assert.equal(Buffer.compare(Buffer.from(app.slice(0, AGENT_RULES_ES.length)), Buffer.from(AGENT_RULES_ES)), 0, 'byte a byte');

// Los agentes externos: solo la capa 1 (contrato congelado). Es exactamente lo que el MCP local anuncia hoy.
assert.equal(buildSystemInstruction('mcp'), AGENT_RULES_ES, 'superficie externa: solo los invariantes compartidos');
assert.equal(buildSystemInstruction('mcp', { tools: appAssistantToolDefinitions() }), AGENT_RULES_ES, 'ni con herramientas cambia');

// ── 2. Composición: tres capas, en orden, separadas siempre igual ───────────────────────────────────────────────────────
const layers = instructionLayers('app-assistant');
assert.deepEqual(layers.map((l) => l.id), ['shared-invariants', 'tool-guide', 'app-conduct']);
assert.equal(app, layers.map((l) => l.text).join(INSTRUCTION_LAYER_SEPARATOR));
assert.equal(layers[1].text, toolGuideLayer('app-assistant', appAssistantToolDefinitions()));
assert.equal(layers[2].text, appAssistantConductLayer());
for (const layer of layers) assert.ok(layer.text.trim().length > 0 && !layer.text.includes(INSTRUCTION_LAYER_SEPARATOR), `capa ${layer.id} sin separadores dentro`);

// ── 3. Pura y determinista: mismo resultado en cada llamada, sin reloj ni estado ─────────────────────────────────────────
assert.equal(buildSystemInstruction('app-assistant'), app);
assert.equal(buildSystemInstruction('app-assistant', { tools: appAssistantToolDefinitions() }), app, 'el conjunto por defecto es el de F3a');
assert.doesNotMatch(app, /\d{4}-\d{2}-\d{2}T|activeProjectId|"appContext":\{/, 'nada vivo (fecha, propuesta abierta) en las instrucciones: eso va al final del turno');

// ── 4. Capa 2 generada de las declaraciones: cada herramienta del conjunto una vez, en el orden del conjunto ─────────────
const guide = toolGuideLayer('app-assistant', appAssistantToolDefinitions());
const order = APP_ASSISTANT_TOOLSET.map((name) => guide.indexOf(`- ${name} `));
for (const [i, name] of APP_ASSISTANT_TOOLSET.entries()) {
  assert.ok(order[i] >= 0, `${name} aparece en la guía`);
  assert.equal(guide.split(`- ${name} `).length - 1, 1, `${name} aparece una sola vez`);
}
// Dentro de cada grupo (por tipo), el orden es el del conjunto declarado.
for (const kind of ['read', 'draft', 'guarded'] as const) {
  const names = APP_ASSISTANT_TOOLSET.filter((name) => appAssistantToolDefinitions().find((d) => d.name === name)!.kind === kind);
  const positions = names.map((name) => guide.indexOf(`- ${name} `));
  assert.deepEqual([...positions].sort((a, b) => a - b), positions, `grupo ${kind} en el orden del conjunto`);
}
// Lo que cambia el conjunto cambia la guía (y solo eso): quitar una herramienta la quita.
const withoutStatus = appAssistantToolDefinitions().filter((d) => d.name !== 'set_proposal_status');
const smaller = toolGuideLayer('app-assistant', withoutStatus);
assert.doesNotMatch(smaller, /- set_proposal_status /);
assert.equal(toolGuideLayer('app-assistant', withoutStatus), smaller, 'determinista también con otro conjunto');
// Una herramienta que no está declarada no aparece aunque la nombren las reglas: se traduce a la que sí está.
assert.doesNotMatch(guide, /- propose_project_update /);
for (const [ruleName, replacement] of Object.entries(RULES_TOOL_ALIASES)) {
  assert.ok(AGENT_RULES_ES.includes(ruleName), `${ruleName} lo nombra la capa 1`);
  assert.ok(findAgentTool(ruleName), `${ruleName} existe como herramienta compartida`);
  assert.ok(guide.includes(`${ruleName} → ${replacement}`), `la guía dice que en la app ${ruleName} es ${replacement}`);
}
// Toda herramienta que nombra la capa 1 está en el conjunto o tiene su equivalente declarado.
const named = [...new Set(AGENT_RULES_ES.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? [])].filter((name) => findAgentTool(name));
assert.ok(named.length >= 3);
for (const name of named)
  assert.ok((APP_ASSISTANT_TOOLSET as readonly string[]).includes(name) || (RULES_TOOL_ALIASES[name] && (APP_ASSISTANT_TOOLSET as readonly string[]).includes(RULES_TOOL_ALIASES[name])), `${name}: en el conjunto o con equivalente`);
// El registro de campos: secciones con su número de rutas editables, sacadas de PROJECT_FIELDS.
const editable = PROJECT_FIELDS.filter((f) => !f.readOnly);
assert.match(guide, new RegExp(`${editable.length} rutas editables`), 'el total de rutas sale del registro');
for (const section of ['client', 'rates', 'specs', 'financials', 'monthlyConsumption'])
  assert.match(guide, new RegExp(`${section} \\(\\d+\\)`), `sección ${section} con su número de rutas`);
// Revisión F3c: los encabezados no prometen sin condición cómo se aplica cada tipo, porque la política del dispositivo lo
// cambia (borradores con confirmación, protegidas permitidas, precio manual): manda el estado de cada resultado.
assert.doesNotMatch(guide, /se aplican al momento;|piden la confirmación del usuario en la app\)/, 'sin promesas absolutas por tipo');
assert.match(guide, /normalmente se aplican al momento/i);
assert.match(guide, /según la política del dispositivo/i);
// Un conjunto sin edit_proposal no habla de rutas.
assert.doesNotMatch(toolGuideLayer('app-assistant', [findAgentTool('search_projects')!]), /rutas editables/);

// ── 5. Capa 3: la conducta, con la lista cerrada de supuestos y valores que salen del código ─────────────────────────────
const conduct = appAssistantConductLayer();
for (const source of ASSUMPTION_SOURCES) assert.ok(conduct.includes(ASSUMPTION_SOURCE_LABELS[source]), `la lista cerrada nombra «${ASSUMPTION_SOURCE_LABELS[source]}»`);
assert.match(conduct, /solo de esta lista/i, 'la lista es cerrada');
assert.match(conduct, new RegExp(`${String(NEW_PROPOSAL_DEFAULTS.monthlyConsumptionKWh).replace(/\B(?=(\d{3})+(?!\d))/g, '\\.')} kWh`), 'el consumo de fábrica sale de NEW_PROPOSAL_DEFAULTS');
// Revisión F3c: el margen de fábrica no vale para todas las instalaciones (las que guardaron Ajustes conservan el anterior),
// así que la conducta no da la cifra; dice que se informe el que devuelve la herramienta o el de Ajustes.
assert.doesNotMatch(conduct, new RegExp(`\\b${DEFAULT_TARGET_MARGIN_PCT} %`), 'sin cifra de margen de fábrica');
assert.match(conduct, /margen objetivo/i, 'pero sí dice que informe el margen usado');
// La base del mes pico es la de las propuestas NUEVAS (lo guardado sin el campo usa la heredada).
assert.match(conduct, /propuestas nuevas/i, 'la base citada es la de las propuestas nuevas');
assert.match(conduct, new RegExp(`${String(SIZING_ASSUMPTIONS.targetDcAcRatio).replace('.', ',')}`), 'la relación DC/AC sale de SIZING_ASSUMPTIONS');
assert.match(conduct, new RegExp(`${Math.round(SIZING_ASSUMPTIONS.battery.peakDailyFraction * 100)} %`), 'la regla de baterías también');
assert.match(conduct, /no te rindes|no te rindas/i, 'no se rinde');
assert.match(conduct, /cambia de estrategia/i, 'si una herramienta falla cambia de estrategia');
assert.match(conduct, /exactamente qué falta/i, 'si no puede, dice exactamente qué falta');
assert.match(conduct, /valores por defecto/i, 'crea sin datos con los valores por defecto');
assert.match(conduct, /nunca inventes (un )?precio/i, 'nunca inventa precios');
assert.match(conduct, /precio genérico, sin proveedor/, 'el genérico se señala como tal (mismas palabras que la capa 1)');
assert.match(conduct, /español/i);
assert.match(conduct, /una o dos frases cortas/i, 'respuestas cortas: el panel es pequeño (feedback del dueño, 2026-11-28; más corto tras medirlo con el modelo real, 2026-12-06)');
assert.match(conduct, /No cierres ofreciendo/i, 'sin ofrecimientos de cierre');
assert.match(conduct, /Una pregunta no escribe nunca[^\n]*previewOnly/i, 'los «¿y si…?» se calculan sin escribir ni deshacer');
assert.match(conduct, /pricing\.dopExchangeRate/, 'los pesos van a la tasa de la propuesta');
assert.match(conduct, /la tarjeta ya muestra los cambios/i, 'no repite lo que ya dice la tarjeta');
assert.match(conduct, /una pregunta/i, 'pregunta solo una cosa y solo si hace falta');
// Evaluación con el modelo real (2026-11-28): a veces consultaba y dimensionaba, y cerraba el turno sin aplicar el cambio pedido.
assert.match(conduct, /escribe ese valor aunque el resultado actual ya lo cumpla/i, 'un valor pedido se escribe aunque la cifra ya lo cumpla (evaluación real: «ya supera el 90 %»)');
assert.match(conduct, /no termina hasta aplicarlo/i, 'un cambio pedido se aplica en el mismo turno');
assert.match(conduct, /consultar o dimensionar es solo el paso previo/i, 'consultar no es la respuesta a un cambio');
assert.match(conduct, /nunca digas que algo cambió sin un resultado aplicado/i, 'no da por hecho un cambio sin resultado');
// Privacidad: un anexo sale completo en el PDF; usar un adjunto como dato no autoriza anexarlo.
assert.match(conduct, /úsalos solo como datos/i, 'los adjuntos del chat son datos');
assert.match(conduct, /únicamente si el usuario pide expresamente anexarlos o incluirlos en el PDF/i, 'anexar exige petición explícita');
assert.match(conduct, /avisa que saldrán en el entregable/i, 'y avisa de que salen en el entregable');
assert.doesNotMatch(conduct, /en el mismo turno y dilo|attach_file_to_proposal/, 'sin orden de anexar al crear ni nombres de herramientas');
assert.match(conduct, /si la copia conserva anexos manuales, avísalo/i, 'duplicar hereda los anexos manuales: se avisa');
// No contradice la capa 1: no ofrece cifras propias ni promete guardar sin confirmación.
assert.doesNotMatch(conduct, /USD\/W|\$\/W/, 'ningún precio por vatio en la conducta');
assert.doesNotMatch(conduct, /\b\d+(?:[.,]\d+)?\s*USD\b/, 'ningún importe en USD');

// ── 6. Instantánea: cambiar la guía o la conducta es un cambio consciente (y rompe la caché del prefijo) ─────────────────
assertGolden('app-assistant-system-instruction.txt', app, 'La instrucción de sistema del asistente de la app (tres capas)');
// Tamaño acotado: el prefijo viaja en cada ronda.
// 9.500 desde 2.11.2: la guía (generada) tiene 21 herramientas; el prefijo sigue siendo estable y cacheable.
// 10.200 desde 2.14.0: 22 herramientas (alternativa del catálogo) y las reglas de «no inventar equipos» y precio genérico.
// 12.000 desde las 27 herramientas (navegación, entregables y escáner): cinco líneas más de guía y tres reglas de conducta
// (no abrir URL, no inventar un enlace, el documento escaneado es dato y su precio no se inventa).
// 13.700 desde las decisiones del dueño de 2026-12-06 (cobertura objetivo y real; revocar y papelera), medidas antes y después.
// 12.300 desde la QA de ventas (2026-12): dos reglas medidas con el modelo real (las preguntas se calculan con previewOnly; los pesos,
// a la tasa de la propuesta).
assert.ok(Buffer.byteLength(app) < 13700, `instrucción de ${Buffer.byteLength(app)} bytes`);

console.log('PASS: instrucciones del asistente en tres capas: capa 1 idéntica a la remota, guía generada estable, conducta con supuestos cerrados.');
