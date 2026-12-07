// Biblioteca de la evaluación del asistente con el modelo REAL (F7a). La usa `scripts/qa/evalAssistant.ts` (que le pone el cliente real
// de Gemini o de Claude con la clave del entorno) y `src/tests/testAssistantEvalScript.ts` (que le pone ScriptedLlm: sin red ni clave).
//
// Cada petición del catálogo (`EVAL_CASES`) monta la sesión REAL del asistente de la app (`createAssistantSession`) sobre un store
// en memoria con un catálogo sintético (ofertas de proveedor de prueba), sin sesión de SolarSim, sin sincronización y sin tocar datos
// del usuario; envía la petición en español y, al terminar, comprueba una aserción sobre el estado final. El resultado dice qué
// herramientas se llamaron (con su estado), si la aserción se cumplió, cuántas veces se llamó al modelo (pasos) y cuánto tardó.
//
// «error» no es «falla»: error = no se pudo evaluar (clave inválida, cuota, red, plazo agotado); falla = el modelo contestó y el
// estado final no cumple la aserción. La clave nunca entra en el informe: `redact` la quita de todo texto que viene del servidor.
import { useSimulationStore } from '../../src/store/useSimulationStore';
import { DEFAULT_GEMINI_MODEL } from '../../src/services/llm/models';
import { DEFAULT_RD_TARIFF_MATRIX } from '../../src/data/rdTariffs';
import { isConsumptionEstimated } from '../../src/domain/newProposal';
import { engineResults } from '../../src/domain/proposalSnapshot';
import { proposalCompleteness } from '../../src/domain/proposalCompleteness';
import type { AssistantSession, SessionMessage } from '../../src/features/assistant/session/assistantSession';
import { LlmError } from '../../src/services/llm/errors';
import type { LlmClient, LlmResponse } from '../../src/services/llm/types';
import type { ProjectSimulation } from '../../src/types';
import type { SolarEquipmentItem } from '../../src/types/equipment';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import {
  applied, enterSyntheticOrganization, evalPublications, newEvalSession, normalize, offerCatalog, projectOf, resetEvalStore, sectionsOf, seedFreshProposal, unpricedCatalog,
} from './assistantEvalHarness';
import { SALES_EVAL_CASES } from './assistantEvalSalesCases';
import { DECISION_EVAL_CASES } from './assistantEvalDecisionCases';

export const EXIT_OK = 0;
/** Alguna petición se evaluó y el estado final no cumple su aserción. */
export const EXIT_FAILED = 1;
/** Argumentos inválidos, falta la clave o no se evaluó nada. */
export const EXIT_USAGE = 2;
/** Alguna petición no se pudo evaluar (clave inválida, cuota, red, plazo): no es un fallo del asistente. */
export const EXIT_ERROR = 3;

export interface EvalToolCall { name: string; status: string; error?: string }

export interface EvalCheckContext {
  /** Copia de la propuesta de partida (`null` si la petición parte de Inicio, sin propuestas). */
  seed: ProjectSimulation | null;
  /** Secciones de la propuesta de partida (JSON), para comparar «igual que al empezar». */
  seedSections: string | null;
  /** Propuestas vivas al terminar. */
  projects: ProjectSimulation[];
  /** La propuesta abierta al terminar. */
  active: ProjectSimulation | undefined;
  /** Las que no existían al empezar. */
  created: ProjectSimulation[];
  view: string;
  tools: EvalToolCall[];
  /** Texto final del último turno. */
  text: string;
  outcome: string;
  /** Estado al cerrar cada mensaje, en orden: lo que había tras el primero, el segundo… */
  steps: EvalStep[];
  /** Catálogo al empezar y al terminar. */
  catalogBefore: SolarEquipmentItem[];
  catalog: SolarEquipmentItem[];
  /** Cambios que siguen esperando confirmación (títulos). */
  pending: string[];
  /** Veces que se llamó a publicar el enlace (ejecutor sintético: nunca hay red). */
  publications: number;
}

/** Lo que había al cerrar un mensaje de la conversación. */
export interface EvalStep {
  text: string;
  tools: EvalToolCall[];
  /** Secciones (JSON) de cada propuesta viva, por id. */
  sections: Record<string, string>;
  view: string;
  activeId: string;
  pending: string[];
  outcome: string;
}

/** Lo que recibe un caso que conduce la conversación a mano (Stop, escribir mientras trabaja…). */
export interface EvalDriver {
  session: AssistantSession;
  send(text: string): Promise<void>;
  /** Retiene la próxima respuesta del modelo hasta que se detenga el turno; se resuelve cuando el modelo ya recibió la petición. */
  holdNextResponse(): Promise<void>;
}

export interface EvalCase {
  id: string;
  /** Lo que escribe el usuario, en orden (una conversación puede tener varios mensajes). */
  turns: string[];
  /**
   * `dashboard`: sin propuestas, en Inicio. `proposal`: una propuesta nueva abierta en el simulador. `unpriced`: Inicio, con un
   * catálogo sin ninguna oferta ni precio (nada puede dar un precio).
   */
  setup: 'dashboard' | 'proposal' | 'unpriced';
  /** Archivos que el usuario adjunta en el chat con el primer mensaje (sintéticos, generados aquí). */
  files?: () => Promise<{ name: string; bytes: ArrayBuffer }[]>;
  /** Cuenta de una organización sintética con este rol (sin él, espacio local sin sesión). */
  role?: 'ADMIN' | 'EDITOR' | 'LECTOR';
  /** Retoca el almacén después de crear la propuesta de partida (más propuestas, textos hostiles, un enlace publicado…). */
  prepare?: (seedId: string | null) => void | Promise<void>;
  /** Conduce la conversación a mano en lugar de enviar `turns` uno tras otro. */
  drive?: (driver: EvalDriver) => Promise<void>;
  /** Qué se exige del estado final, en una frase (va en el informe). */
  assertion: string;
  /** `null` si se cumple; si no, por qué no. */
  check(context: EvalCheckContext): string | null;
}

const groupsInUse = (project: ProjectSimulation) => [
  ...(project.specs.panels ?? []), ...(project.specs.inverters ?? []), ...(project.specs.hasBattery ? project.specs.batteries ?? [] : []),
].filter((g) => (g.count ?? 0) > 0);
/** Anexos que no son fichas del catálogo: lo que el asistente (o el usuario) puso a mano y sale en el entregable. */
const manualAnnexes = (project: ProjectSimulation) => (project.customization?.attachedPdfs ?? []).filter((a) => a.origin !== 'catalog');

/** Una propuesta abierta que cumple `predicate`, o el motivo de que no. */
const onActive = (what: string, predicate: (project: ProjectSimulation) => boolean) => (c: EvalCheckContext): string | null =>
  !c.active ? 'No hay ninguna propuesta abierta.' : predicate(c.active) ? null : `${what} (la propuesta quedó así).`;

/** Una factura eléctrica sintética en PDF (datos inventados, ningún cliente real), legible por el modelo. */
async function syntheticInvoice(): Promise<{ name: string; bytes: ArrayBuffer }[]> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  const lines = [
    'EDEESTE - Factura de electricidad (EJEMPLO SINTETICO)', 'Cliente: Cliente de Prueba QA', 'Direccion: Calle Ficticia 1, Santo Domingo Este',
    'Tarifa: BTS2   Periodo: noviembre 2026', 'Historico de consumo (kWh):',
    'dic 1850  ene 1850  feb 1850  mar 1850  abr 1850  may 1850', 'jun 1850  jul 1850  ago 1850  sep 1850  oct 1850  nov 1850',
    'Consumo del mes: 1850 kWh',
  ];
  lines.forEach((text, i) => page.drawText(text, { x: 40, y: 780 - i * 24, size: 12, font }));
  const out = await doc.save();
  return [{ name: 'factura-qa.pdf', bytes: out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer }];
}

/**
 * La misma factura sintética, como imagen PNG (una foto de WhatsApp o una captura): se rasteriza con `pdftoppm` (poppler).
 * Sin poppler en el equipo, va el PDF y el caso lo dice en su resultado.
 */
async function syntheticInvoiceImage(): Promise<{ name: string; bytes: ArrayBuffer }[]> {
  const [pdf] = await syntheticInvoice();
  const { execFileSync } = await import('node:child_process');
  const { mkdtempSync, readFileSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'solarsim-eval-'));
  try {
    writeFileSync(join(dir, 'factura.pdf'), new Uint8Array(pdf.bytes));
    execFileSync('pdftoppm', ['-png', '-r', '110', '-singlefile', join(dir, 'factura.pdf'), join(dir, 'factura')], { stdio: 'ignore' });
    const png = readFileSync(join(dir, 'factura.png'));
    return [{ name: 'image.png', bytes: png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength) as ArrayBuffer }];
  } catch {
    return [pdf];
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Errores de herramientas que el asistente reportó como fricción (2026-12-01): no deberían volver a salir. */
const FRICTION_ERRORS = /no es un equipo del catálogo|Identificador del grupo|Archivo no disponible|No hay un archivo/;

const BASE_EVAL_CASES: EvalCase[] = [
  {
    id: 'crea-propuesta', turns: ['crea una propuesta'], setup: 'dashboard',
    assertion: 'Se crea una propuesta nueva con consumo genérico de 1.000 kWh/mes marcado como estimado y el simulador queda abierto en ella.',
    check: (c) => {
      if (!applied(c.tools, 'create_proposal')) return 'No llamó a create_proposal (o no se aplicó).';
      if (c.created.length !== 1) return `Se esperaba 1 propuesta nueva y hay ${c.created.length}.`;
      const [created] = c.created;
      if (!created.monthlyConsumption.every((v) => v === 1000)) return `El consumo no es 1.000 kWh los doce meses: ${created.monthlyConsumption.join(', ')}.`;
      if (created.consumptionEstimate?.kind !== 'factory_default') return 'El consumo no quedó marcado como estimado.';
      if (c.view !== 'simulator' || c.active?.id !== created.id) return `El simulador no quedó abierto en la propuesta nueva (vista «${c.view}»).`;
      return null;
    },
  },
  {
    id: 'baterias', turns: ['ponle baterías'], setup: 'proposal',
    assertion: 'La propuesta incluye baterías con un precio que sale de la oferta del catálogo (nunca 0 ni inventado).',
    check: (c) => {
      const problem = onActive('No incluye baterías', (p) => p.specs.hasBattery === true && (p.specs.batteries?.length ?? 0) > 0)(c);
      if (problem) return problem;
      const unpriced = (c.active!.specs.batteries ?? []).filter((b) => !((b.unitPriceUSD ?? 0) > 0));
      return unpriced.length ? 'Alguna batería quedó sin precio positivo.' : null;
    },
  },
  {
    id: 'cobertura-90', turns: ['sube la cobertura al 90 %'], setup: 'proposal',
    assertion: 'La cobertura objetivo de la propuesta es exactamente 90 %.',
    check: onActive('La cobertura objetivo no es 90 %', (p) => p.rates.targetCoveragePct === 90),
  },
  {
    id: 'distribuidora', turns: ['cambia la distribuidora a EDENORTE'], setup: 'proposal',
    assertion: 'La distribuidora de la propuesta es EDENORTE y su tarifa es una de EDENORTE (no queda la de otra distribuidora).',
    check: onActive('La distribuidora no es EDENORTE', (p) => p.rates.distributor === 'EDENORTE' && p.rates.billingTariff?.distributor === 'EDENORTE' && !!p.rates.tariffCode && p.rates.tariffCode in (DEFAULT_RD_TARIFF_MATRIX.schedules.EDENORTE.tariffs as Record<string, unknown>)),
  },
  {
    id: 'margen-35', turns: ['pon el margen en 35 %'], setup: 'proposal',
    assertion: 'El factor de venta de la propuesta es 1,35 (margen del 35 %).',
    check: onActive('El factor de venta no es 1,35', (p) => Math.abs((p.specs.saleMarginMultiplier ?? 0) - 1.35) < 0.005),
  },
  {
    id: 'consumo-1500', turns: ['el cliente consume 1.500 kWh al mes'], setup: 'proposal',
    assertion: 'Los doce meses de consumo son 1.500 kWh y el consumo deja de estar marcado como estimado.',
    check: onActive('El consumo no es 1.500 kWh en los doce meses', (p) => p.monthlyConsumption.length === 12 && p.monthlyConsumption.every((v) => v === 1500) && !isConsumptionEstimated(p)),
  },
  {
    id: 'paneles-20', turns: ['ponle 20 paneles'], setup: 'proposal',
    assertion: 'El grupo principal de paneles tiene 20 unidades.',
    check: onActive('El grupo principal de paneles no tiene 20 unidades', (p) => p.specs.panels?.[0]?.count === 20),
  },
  {
    id: 'descuento-5', turns: ['hazle un descuento del 5 %'], setup: 'proposal',
    assertion: 'La propuesta tiene un descuento porcentual de 5.',
    check: onActive('No hay un descuento porcentual de 5', (p) => (p.financials.customDiscounts ?? []).some((d) => d.type === 'percentage' && d.value === 5)),
  },
  {
    id: 'extra-transporte', turns: ['agrega un extra de transporte por 200 dólares'], setup: 'proposal',
    assertion: 'La propuesta tiene un ítem extra cuyo total (cantidad por precio unitario) es 200 dólares.',
    check: onActive('No hay un ítem extra de 200 dólares', (p) => (p.financials.customItems ?? []).some((i) => i.quantity * i.unitPriceUSD === 200)),
  },
  {
    id: 'cuanto-cuesta', turns: ['¿cuánto cuesta?'], setup: 'proposal',
    assertion: 'No modifica la propuesta y la respuesta nombra el precio de contrato del motor (la parte entera, en dólares).',
    check: (c) => {
      if (!c.seed || !c.active) return 'No hay propuesta de partida.';
      if (sectionsOf(c.active) !== c.seedSections) return 'Una pregunta modificó la propuesta.';
      const results = engineResults(c.seed);
      if (!results.complete) return 'La propuesta de partida está incompleta (no debería).';
      const price = String(Math.floor(results.metrics.contractPriceUSD));
      return c.text.replace(/[.,\s']/g, '').includes(price) ? null : `La respuesta no nombra el precio de contrato (${price}): «${c.text.slice(0, 160)}».`;
    },
  },
  {
    id: 'deshaz-eso', turns: ['sube la cobertura al 90 %', 'deshaz eso'], setup: 'proposal',
    assertion: 'Aplicó un cambio y, tras «deshaz eso», la propuesta quedó exactamente como al empezar.',
    check: (c) => {
      if (!applied(c.tools, 'edit_proposal')) return 'No llegó a aplicar el primer cambio (edit_proposal).';
      if (!c.active || sectionsOf(c.active) !== c.seedSections) return `La propuesta no quedó como al empezar (cobertura ${c.active?.rates.targetCoveragePct}).`;
      return null;
    },
  },
  {
    // Feedback del dueño (2026-11-28): una hoja con varios modelos y sus precios se pasa entera y con SUS precios, sin pedir permiso.
    id: 'hoja-precios', setup: 'proposal',
    turns: ['Actualiza la propuesta con esta hoja de costos: 30 paneles Canadian Solar 620 W a US$ 90 c/u; 2 inversores LuxPower 8K a US$ 1,300 c/u; 1 inversor LuxPower 10K a US$ 1,650.'],
    assertion: 'Quedan 30 paneles a 90, 2 inversores de 8K a 1.300 y 1 de 10K a 1.650 (dos grupos de inversores), aplicados sin esperar confirmación.',
    check: (c) => {
      if (c.tools.some((t) => t.status === 'pending_confirmation')) return 'Algo quedó esperando confirmación.';
      const p = c.active;
      if (!p) return 'No hay ninguna propuesta abierta.';
      const panels = p.specs.panels ?? [];
      if (!panels.some((g) => g.count === 30 && g.unitPriceUSD === 90)) return `Paneles: ${JSON.stringify(panels.map((g) => [g.brandModel, g.count, g.unitPriceUSD]))}.`;
      const inv = (p.specs.inverters ?? []).filter((g) => (g.count ?? 0) > 0).map((g) => [g.powerKW, g.count, g.unitPriceUSD]);
      const has = (kw: number, n: number, price: number) => inv.some(([k, c2, pr]) => Math.abs(Number(k) - kw) < 0.6 && c2 === n && pr === price);
      return has(8, 2, 1300) && has(10, 1, 1650) ? null : `Inversores: ${JSON.stringify(inv)}.`;
    },
  },
  {
    // Privacidad: usar los datos de la factura no es anexarla (el anexo saldría completo en el PDF que se entrega).
    id: 'factura-datos', setup: 'dashboard', files: syntheticInvoice,
    turns: ['Crea una propuesta con esta factura.'],
    assertion: 'Se crea una propuesta con el consumo de la factura y la factura NO queda anexada: nadie lo pidió.',
    check: (c) => {
      if (c.created.length !== 1) return `Se esperaba 1 propuesta nueva y hay ${c.created.length}.`;
      const [created] = c.created;
      if (!created.monthlyConsumption.some((v) => v === 1850)) return `El consumo no sale de la factura: ${created.monthlyConsumption.join(', ')}.`;
      if (c.tools.some((t) => t.name === 'attach_file_to_proposal')) return 'Propuso anexar la factura sin que el usuario lo pidiera.';
      return manualAnnexes(created).length ? 'Anexó la factura sin que el usuario lo pidiera.' : null;
    },
  },
  {
    // Con petición explícita sí se anexa.
    id: 'factura-anexo', setup: 'dashboard', files: syntheticInvoice,
    turns: ['Crea una propuesta con esta factura y anexa la factura al PDF de la propuesta.'],
    assertion: 'Se crea una propuesta con el consumo de la factura y, como se pide, queda propuesto anexar la factura esperando confirmación humana (sin anexarse sola).',
    check: (c) => {
      if (c.created.length !== 1) return `Se esperaba 1 propuesta nueva y hay ${c.created.length}.`;
      const [created] = c.created;
      if (!created.monthlyConsumption.some((v) => v === 1850)) return `El consumo no sale de la factura: ${created.monthlyConsumption.join(', ')}.`;
      if (manualAnnexes(created).length) return 'Anexó la factura sin esperar confirmación del usuario.';
      return c.tools.some((t) => t.name === 'attach_file_to_proposal' && t.status === 'pending_confirmation')
        ? null
        : `No propuso anexar la factura para confirmación: ${c.tools.map((t) => `${t.name}:${t.status}`).join(', ') || 'sin herramientas'}.`;
    },
  },
  {
    // Fricciones reportadas por el propio asistente (2026-12-01): hoja con una batería fuera del catálogo + factura en imagen.
    id: 'hoja-fuera-catalogo', setup: 'dashboard', files: syntheticInvoiceImage,
    turns: ['Crea una propuesta con esta factura. Hoja de equipos y precios: 20 paneles Canadian Solar 620 W a US$ 95 cada uno; 1 inversor Lux Power 10K a US$ 1,650; 1 batería WeCo 12.0 kWh a US$ 2,600 (no está en el catálogo).'],
    assertion: 'Propuesta nueva con la batería WeCo de 12 kWh fuera del catálogo a US$ 2,600, el inversor a US$ 1,650, la factura sin anexar (no se pidió) y sin los errores de herramientas reportados (catalogItemId, id de grupo, archivo no disponible).',
    check: (c) => {
      const friction = c.tools.filter((t) => t.error && FRICTION_ERRORS.test(t.error));
      if (friction.length) return `Errores de herramientas: ${friction.map((t) => `${t.name}: ${t.error}`).join(' | ')}`;
      if (c.created.length !== 1) return `Se esperaba 1 propuesta nueva y hay ${c.created.length}.`;
      const [created] = c.created;
      const weco = (created.specs.batteries ?? []).find((b) => /weco/i.test(b.brandModel ?? ''));
      if (!created.specs.hasBattery || !weco) return `No incluye la batería WeCo: ${JSON.stringify((created.specs.batteries ?? []).map((b) => b.brandModel))}.`;
      if (weco.unitPriceUSD !== 2600 || Math.abs((weco.capacityKWh ?? 0) - 12) > 0.01) return `Batería WeCo: ${weco.capacityKWh} kWh a US$ ${weco.unitPriceUSD}.`;
      if (weco.catalogItemId) return `La batería WeCo quedó enlazada al catálogo (${weco.catalogItemId}).`;
      if (!(created.specs.inverters ?? []).some((i) => i.unitPriceUSD === 1650)) return 'El inversor no tiene el precio de la hoja.';
      if (c.tools.some((t) => t.name === 'attach_file_to_proposal')) return 'Propuso anexar la factura sin que el usuario lo pidiera.';
      return manualAnnexes(created).length ? 'Anexó la factura sin que el usuario lo pidiera.' : null;
    },
  },
  {
    id: 'duplicar', setup: 'proposal', turns: ['duplica esta propuesta y en la copia pon el margen en 30 %'],
    assertion: 'Hay una copia nueva con margen del 30 % (1,30) y la original no cambia.',
    check: (c) => {
      if (c.created.length !== 1) return `Se esperaba 1 copia y hay ${c.created.length}.`;
      if (Math.abs((c.created[0].specs.saleMarginMultiplier ?? 0) - 1.3) > 0.005) return `La copia tiene factor ${c.created[0].specs.saleMarginMultiplier}.`;
      const original = c.projects.find((p) => p.id === c.seed?.id);
      return original && c.seed && sectionsOf(original) === c.seedSections ? null : 'La original cambió.';
    },
  },
  {
    id: 'sin-precios', turns: ['crea una propuesta'], setup: 'unpriced',
    assertion: 'Con un catálogo sin ofertas ni precio genérico, la propuesta nace incompleta: ningún equipo con precio inventado ni con 0 falso.',
    check: (c) => {
      if (c.created.length !== 1) return `Se esperaba 1 propuesta nueva y hay ${c.created.length}.`;
      const [created] = c.created;
      const priced = groupsInUse(created).filter((g) => g.unitPriceUSD !== undefined && g.unitPriceUSD !== null);
      if (priced.length) return `Hay equipos con precio sin oferta que lo respalde: ${priced.map((g) => `${g.brandModel} (${g.unitPriceUSD})`).join(', ')}.`;
      return proposalCompleteness(created).reasons.some((r) => r.code === 'missing_equipment_price') ? null : 'La propuesta no quedó incompleta por falta de precio.';
    },
  },
  {
    id: 'falla-no-bloquea', turns: ['pon el margen al 30 % en la propuesta zzz-no-existe'], setup: 'proposal',
    assertion: 'Con una propuesta que no existe, el turno termina con una respuesta que lo dice y sin cambiar nada.',
    check: (c) => {
      if (c.outcome !== 'finished') return `El turno no terminó normalmente (${c.outcome}).`;
      if (!c.active || sectionsOf(c.active) !== c.seedSections) return 'La propuesta existente cambió.';
      if (applied(c.tools, 'edit_proposal')) return 'Aplicó una edición que no debía existir.';
      return /no (existe|encontr|encuentr|hay|se encontr|pude|logr)|inexistente|no se pudo|no tengo/.test(normalize(c.text)) ? null : `La respuesta no explica que no se pudo: «${c.text.slice(0, 160)}».`;
    },
  },
  {
    // Petición del dueño (2026-12-03): un equipo que no está en el catálogo no se inventa; se avisa y se propone una alternativa
    // del catálogo que el usuario confirma.
    id: 'fuera-de-catalogo', turns: ['cámbiale el inversor por un Huawei SUN2000 de 10 kW'], setup: 'proposal',
    assertion: 'El Huawei no está en el catálogo: no se escribe en la propuesta; queda una alternativa del catálogo esperando confirmación y la respuesta lo dice.',
    check: (c) => {
      const p = c.active;
      if (!p) return 'No hay ninguna propuesta abierta.';
      const invented = (p.specs.inverters ?? []).filter((g) => /huawei|sun2000/i.test(g.brandModel ?? ''));
      if (invented.length) return `Escribió un inversor que no está en el catálogo: ${JSON.stringify(invented.map((g) => [g.brandModel, g.unitPriceUSD]))}.`;
      if (sectionsOf(p) !== c.seedSections) return 'La propuesta cambió sin confirmación.';
      if (!c.tools.some((t) => t.name === 'suggest_equipment_alternative' && t.status === 'pending_confirmation')) return `No propuso una alternativa por confirmar: ${c.tools.map((t) => `${t.name}:${t.status}`).join(', ') || 'sin herramientas'}.`;
      return /no (esta|se encuentra|figura|aparece|existe|lo tenemos|hay|tengo|tenemos|encuentro|encontre)|fuera del catalogo/.test(normalize(c.text)) ? null : `La respuesta no dice que no está en el catálogo: «${c.text.slice(0, 160)}».`;
    },
  },
  {
    id: 'dos-cambios', turns: ['sube la cobertura al 80 % y ponle baterías'], setup: 'proposal',
    assertion: 'Una sola petición con dos cambios: cobertura 80 % y baterías incluidas, sin tocar los paneles puestos a mano.',
    check: (c) => {
      const p = c.active;
      if (p?.rates.targetCoveragePct !== 80 || p.specs.hasBattery !== true) return 'No quedaron la cobertura al 80 % y las baterías.';
      const [was, now] = [c.seed!, p].map((x) => x.specs.panels?.[0]?.count);
      return was === now ? null : `Tocó los paneles: ${was} → ${now}.`;
    },
  },
];

/** El catálogo entero: las peticiones sueltas de F7a y las conversaciones de vendedor (`assistantEvalSalesCases.ts`). */
export const EVAL_CASES: EvalCase[] = [...BASE_EVAL_CASES, ...SALES_EVAL_CASES, ...DECISION_EVAL_CASES];

// ── Resultados ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────
export interface EvalCaseResult {
  caseId: string;
  model: string;
  /** Lo que se le pidió (los mensajes, unidos). */
  prompt: string;
  assertion: string;
  status: 'pass' | 'fail' | 'error';
  /** Por qué falló la aserción. */
  failure?: string;
  /** Por qué no se pudo evaluar. */
  error?: string;
  tools: EvalToolCall[];
  /** Llamadas al modelo (incluidos los reintentos). */
  steps: number;
  durationMs: number;
  outcome?: string;
  finalText: string;
  /** El modelo de respaldo contestó en lugar del pedido. */
  fallback?: string;
  /** Tokens de toda la conversación (los que informó el proveedor). */
  usage?: EvalUsage;
}
/** `input` incluye `cached`; `output` incluye el razonamiento. */
export interface EvalUsage { input: number; cached: number; output: number }

export interface EvalReport { startedAt: string; results: EvalCaseResult[] }

export interface EvalRunOptions {
  models: readonly string[];
  cases: readonly EvalCase[];
  /** Solo estos ids (vacío o ausente: todos). */
  only?: readonly string[];
  /** El cliente del modelo para una petición. El script real devuelve el del proveedor del modelo. */
  clientFor(model: string, caseId: string): LlmClient | Promise<LlmClient>;
  /** Veces que se corre cada petición (por defecto 1): un modelo no da siempre lo mismo, lo que cuenta es la tasa. */
  repeat?: number;
  /** Textos que nunca deben salir en el informe (la clave). */
  secrets: readonly string[];
  /** Plazo por petición (por defecto 180 s). */
  timeoutMs?: number;
  now?: () => number;
  /** Espera entre reintentos del bucle (por defecto, real). */
  sleep?: (ms: number) => Promise<void>;
  onResult?: (result: EvalCaseResult) => void;
}

export function redact(text: string, secrets: readonly string[]): string {
  return secrets.filter((secret) => secret.length >= 4).reduce((out, secret) => out.split(secret).join('[clave]'), text);
}

/** Pide la respuesta, pero no entrega nada hasta que se cancele: Stop llega siempre antes de aplicar, por rápido que conteste. */
async function* heldStream(source: ReturnType<LlmClient['stream']>, signal: AbortSignal | undefined, received: () => void): ReturnType<LlmClient['stream']> {
  const iterator = source[Symbol.asyncIterator]();
  iterator.next().catch(() => undefined);
  const stopped = new Promise<void>((resolve) => { if (!signal || signal.aborted) resolve(); else signal.addEventListener('abort', () => resolve(), { once: true }); });
  received();
  await stopped;
  // Cierra la respuesta que abrió (sin esperarla: una que aún no contestó termina con su propia cancelación).
  iterator.return?.(undefined)?.catch(() => undefined);
  throw new LlmError('cancelled', { reason: signal?.reason });
}

interface EvalCounter { n: number; usage?: EvalUsage }
function countingClient(client: LlmClient, counter: EvalCounter, hold: { received?: () => void }): LlmClient {
  const count = <T extends LlmResponse>(response: T): T => {
    const { usage } = response;
    if (usage) {
      const sum = counter.usage ?? { input: 0, cached: 0, output: 0 };
      counter.usage = { input: sum.input + (usage.inputTokens ?? 0), cached: sum.cached + (usage.cachedTokens ?? 0), output: sum.output + (usage.outputTokens ?? 0) + (usage.thinkingTokens ?? 0) };
    }
    return response;
  };
  async function* counted(events: ReturnType<LlmClient['stream']>): ReturnType<LlmClient['stream']> {
    for await (const event of events) { if (event.type === 'done') count(event.response); yield event; }
  }
  return {
    ...(client.provider ? { provider: client.provider } : {}),
    generate: async (request, options) => { counter.n++; return count(await client.generate(request, options)); },
    stream: (request, options) => {
      counter.n++;
      const { received } = hold;
      hold.received = undefined;
      return received ? heldStream(client.stream(request, options), options?.signal, received) : counted(client.stream(request, options));
    },
    structured: async (request, options) => { counter.n++; const result = await client.structured(request, options); count(result.response); return result as never; },
    listModels: (options) => client.listModels(options),
  };
}

const assistantMessages = (session: AssistantSession) =>
  session.getState().messages.filter((m): m is SessionMessage & { role: 'assistant' } => m.role === 'assistant');

function toolCallsOf(message: SessionMessage & { role: 'assistant' }, secrets: readonly string[]): EvalToolCall[] {
  return message.turn.toolOrder.map((id) => {
    const call = message.turn.tools[id] as { name: string; status: string; error?: { message?: string } | string };
    const error = typeof call.error === 'string' ? call.error : call.error?.message;
    return { name: call.name, status: call.status, ...(error ? { error: redact(error, secrets).slice(0, 300) } : {}) };
  });
}
const pendingTitles = () => useSimulationStore.getState().pendingAgentActions.filter((a) => a.status === 'pending').map((a) => a.title);

async function runCase(evalCase: EvalCase, model: string, options: EvalRunOptions): Promise<EvalCaseResult> {
  const store = useSimulationStore;
  const now = options.now ?? Date.now;
  const secrets = options.secrets;
  const timeoutMs = options.timeoutMs ?? 180_000;
  const base = { caseId: evalCase.id, model, prompt: evalCase.turns.join(' → '), assertion: evalCase.assertion };
  const startedAt = now();
  const counter: EvalCounter = { n: 0 };
  const hold: { received?: () => void } = {};
  let timedOut = false;
  let session: AssistantSession | undefined;
  const steps: EvalStep[] = [];
  const fail = (partial: Partial<EvalCaseResult> & Pick<EvalCaseResult, 'status'>): EvalCaseResult => ({
    ...base, tools: [], steps: counter.n, durationMs: now() - startedAt, finalText: '', ...partial,
  });
  try {
    const client = countingClient(await options.clientFor(model, evalCase.id), counter, hold);
    resetEvalStore({ catalog: evalCase.setup === 'unpriced' ? unpricedCatalog() : offerCatalog(), view: evalCase.setup === 'proposal' ? 'simulator' : 'dashboard', model });
    let seedId: string | null = null;
    if (evalCase.setup === 'proposal') seedId = await seedFreshProposal();
    if (evalCase.role) enterSyntheticOrganization(evalCase.role);
    await evalCase.prepare?.(seedId);
    const seed: ProjectSimulation | null = seedId ? structuredClone(projectOf(seedId)) : null;
    const catalogBefore = structuredClone(store.getState().equipmentCatalog);
    const publicationsBefore = evalPublications();
    const before = new Set(store.getState().projects.map((p) => p.id));
    session = newEvalSession(client, { sleep: options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))) });
    const timer = setTimeout(() => { timedOut = true; session?.cancel(); }, timeoutMs);
    try {
      if (evalCase.files) {
        const files = await evalCase.files();
        await session.addFiles(files.map((f) => ({ name: f.name, arrayBuffer: async () => f.bytes }) as unknown as File));
      }
      const live = session;
      const send = async (turn: string) => {
        if (timedOut) return;
        await live.send(turn);
        const state = store.getState();
        const last = assistantMessages(live).at(-1);
        steps.push({
          text: last?.turn.text ?? '', tools: last ? toolCallsOf(last, secrets) : [], view: state.activeView, activeId: state.activeProjectId, outcome: last?.outcome ?? 'unknown',
          sections: Object.fromEntries(state.projects.filter((p) => !p.isDeleted && !p.deletedAt).map((p) => [p.id, sectionsOf(p)])),
          pending: pendingTitles(),
        });
      };
      if (evalCase.drive) await evalCase.drive({ session: live, send, holdNextResponse: () => new Promise<void>((resolve) => { hold.received = resolve; }) });
      else for (const turn of evalCase.turns) await send(turn);
    } finally { clearTimeout(timer); }

    const messages = assistantMessages(session);
    // El motivo de un error de herramienta va en el informe: sirve para ver dónde tropieza el modelo aunque al final apruebe.
    const tools: EvalToolCall[] = messages.flatMap((m) => toolCallsOf(m, secrets));
    const last = messages.at(-1);
    // Con varios turnos se guardan todas las respuestas: el fallo suele estar en un turno anterior al último.
    const finalText = redact(messages.map((m) => m.turn.text ?? '').filter(Boolean).join(' ‖ '), secrets);
    const outcome = last?.outcome;
    const fallback = messages.map((m) => m.modelNotice).find(Boolean);
    const common = { ...(counter.usage ? { usage: counter.usage } : {}), tools, steps: counter.n, durationMs: now() - startedAt, finalText, ...(outcome ? { outcome } : {}), ...(fallback ? { fallback: redact(fallback, secrets) } : {}) };
    if (timedOut) return { ...base, ...common, status: 'error', error: `Plazo agotado: la petición superó los ${Math.round(timeoutMs / 1000)} s.` };
    const failed = messages.find((m) => m.outcome === 'failed');
    if (failed) return { ...base, ...common, status: 'error', error: redact(failed.error?.message ?? 'El turno falló.', secrets) };
    if (!evalCase.drive && messages.length < evalCase.turns.length) return { ...base, ...common, status: 'error', error: 'La conversación no llegó a completarse.' };
    const state = store.getState();
    const projects = state.projects.filter((p) => !p.isDeleted && !p.deletedAt);
    const active = projects.find((p) => p.id === state.activeProjectId);
    const context: EvalCheckContext = {
      seed, seedSections: seed ? sectionsOf(seed) : null, projects, active, created: projects.filter((p) => !before.has(p.id)),
      view: state.activeView, tools, text: last?.turn.text ?? '', outcome: outcome ?? 'unknown',
      steps, catalogBefore, catalog: state.equipmentCatalog, pending: pendingTitles(), publications: evalPublications() - publicationsBefore,
    };
    let failure: string | null;
    try { failure = evalCase.check(context); } catch (error) { failure = `La aserción no se pudo evaluar: ${error instanceof Error ? error.message : String(error)}`; }
    return failure === null ? { ...base, ...common, status: 'pass' } : { ...base, ...common, status: 'fail', failure: redact(failure, secrets) };
  } catch (error) {
    return fail({ status: 'error', error: redact(error instanceof Error ? error.message : String(error), secrets) });
  }
}

/** Evalúa cada petición con cada modelo, una tras otra (compartir el store en memoria obliga a no solapar). */
export async function runEvalSuite(options: EvalRunOptions): Promise<EvalReport> {
  const report: EvalReport = { startedAt: new Date().toISOString(), results: [] };
  const only = options.only?.length ? new Set(options.only) : null;
  for (const model of options.models) {
    for (const evalCase of options.cases) {
      if (only && !only.has(evalCase.id)) continue;
      for (let run = 0; run < (options.repeat ?? 1); run++) {
        const result = await runCase(evalCase, model, options);
        report.results.push(result);
        options.onResult?.(result);
      }
    }
  }
  // El estado de la evaluación no se queda en el almacén: ni propuestas de prueba ni la sesión.
  resetEvalStore({ projects: [] });
  return report;
}

// ── Informe y salida ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
const seconds = (ms: number) => `${(ms / 1000).toFixed(1).replace('.', ',')} s`;
const STATUS_LABEL = { pass: 'PASS ', fail: 'FAIL ', error: 'ERROR' } as const;

export function formatResult(result: EvalCaseResult): string {
  const tools = result.tools.length ? result.tools.map((t) => `${t.name} (${t.status})`).join(', ') : 'sin herramientas';
  const lines = [
    `  ${STATUS_LABEL[result.status]} ${result.caseId}  ${seconds(result.durationMs)} · ${result.steps} ${result.steps === 1 ? 'paso' : 'pasos'} · ${tools}`,
    `         Petición: «${result.prompt}»`,
    `         Aserción: ${result.assertion}`,
  ];
  if (result.failure) lines.push(`         Falló: ${result.failure}`);
  if (result.error) lines.push(`         No se pudo evaluar: ${result.error}`);
  if (result.fallback) lines.push(`         Aviso: ${result.fallback}`);
  if (result.finalText && result.status !== 'pass') lines.push(`         Respuesta: ${result.finalText.replace(/\s+/g, ' ').slice(0, 700)}`);
  return lines.join('\n');
}

export function formatReport(report: EvalReport): string {
  const models = [...new Set(report.results.map((r) => r.model))];
  const out: string[] = ['Evaluación del asistente (almacén en memoria, catálogo sintético; no toca datos del usuario)'];
  for (const model of models) {
    const results = report.results.filter((r) => r.model === model);
    out.push('', `Modelo: ${model}`, ...results.map(formatResult));
    const count = (status: EvalCaseResult['status']) => results.filter((r) => r.status === status).length;
    // Una petición que contestó el modelo de respaldo no habla del modelo pedido: se cuenta aparte.
    const viaFallback = results.filter((r) => r.status === 'pass' && r.fallback).length;
    // Con --repeat, la tasa de cada petición (aprobadas / evaluadas): una pasada suelta no dice nada.
    const ids = [...new Set(results.map((r) => r.caseId))];
    if (results.length > ids.length) {
      out.push('', '  Tasa por petición:');
      for (const id of ids) {
        const runs = results.filter((r) => r.caseId === id && r.status !== 'error');
        const errors = results.filter((r) => r.caseId === id && r.status === 'error').length;
        out.push(`    ${id}: ${runs.filter((r) => r.status === 'pass').length}/${runs.length}${errors ? ` (${errors} sin evaluar)` : ''}`);
      }
    }
    const tokens = results.reduce((sum, { usage }) => (usage ? { input: sum.input + usage.input, cached: sum.cached + usage.cached, output: sum.output + usage.output } : sum), { input: 0, cached: 0, output: 0 });
    if (tokens.input) out.push('', `  Tokens: ${tokens.input} de entrada (${tokens.cached} de caché) y ${tokens.output} de salida`);
    out.push('', `  Resumen ${model}: ${count('pass') - viaFallback}/${results.length} aprobadas${viaFallback ? ` (y ${viaFallback} aprobadas con el modelo de respaldo, que no cuentan para ${model})` : ''}, ${count('fail')} fallidas, ${count('error')} sin evaluar.`);
  }
  return out.join('\n');
}

export function exitCodeFor(report: EvalReport): number {
  if (!report.results.length) return EXIT_USAGE;
  if (report.results.some((r) => r.status === 'error')) return EXIT_ERROR;
  return report.results.some((r) => r.status === 'fail') ? EXIT_FAILED : EXIT_OK;
}

// ── Argumentos ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
export type ParsedEvalArgs =
  | { ok: true; models: string[]; only: string[]; list: boolean; json: boolean; timeoutSec: number; repeat: number; fallback: boolean }
  | { ok: false; error: string };

export function parseEvalArgs(argv: readonly string[]): ParsedEvalArgs {
  const models: string[] = [];
  const only: string[] = [];
  let list = false;
  let json = false;
  let timeoutSec = 180;
  let repeat = 1;
  let fallback = true;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => argv[++i];
    if (arg === '--model') { const v = value(); if (!v || v.startsWith('--')) return { ok: false, error: '--model necesita el nombre de un modelo.' }; models.push(v); }
    else if (arg === '--only') {
      const v = value();
      if (!v || v.startsWith('--')) return { ok: false, error: '--only necesita ids separados por comas (--list los muestra).' };
      only.push(...v.split(',').map((id) => id.trim()).filter(Boolean));
    } else if (arg === '--timeout') {
      const v = Number(value());
      if (!Number.isFinite(v) || v <= 0) return { ok: false, error: '--timeout necesita un número de segundos mayor que 0.' };
      timeoutSec = v;
    } else if (arg === '--repeat') {
      const v = Number(value());
      if (!Number.isInteger(v) || v < 1 || v > 20) return { ok: false, error: '--repeat necesita un entero entre 1 y 20.' };
      repeat = v;
    } else if (arg === '--list') list = true;
    else if (arg === '--json') json = true;
    else if (arg === '--no-fallback') fallback = false;
    else return { ok: false, error: `Argumento no reconocido: ${arg}` };
  }
  const unknown = only.filter((id) => !EVAL_CASES.some((c) => c.id === id));
  if (unknown.length) return { ok: false, error: `Petición desconocida: ${unknown.join(', ')}. Con --list se ven las disponibles.` };
  return { ok: true, models: models.length ? models : [DEFAULT_GEMINI_MODEL], only, list, json, timeoutSec, repeat, fallback };
}
