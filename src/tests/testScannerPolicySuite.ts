// Suite consolidada «Scanner and policy». Cada sección es una suite original (su nombre) con todas sus comprobaciones; el kit
// restaura store, fetch y localStorage entre secciones.
import { section, suite } from './support/testKitB';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { parseDatasheetWithGemini, DATASHEET_RESPONSE_SCHEMA } from '../services/geminiDatasheetService';
import { GeminiPriceCatalogService, PRICE_CATALOG_RESPONSE_SCHEMA } from '../services/geminiPriceCatalogService';
import { GeminiTariffService, TARIFF_RESPONSE_SCHEMA } from '../services/geminiTariffService';
import { LlmError } from '../services/llm/errors';
import { DEFAULT_GEMINI_MODEL, FALLBACK_GEMINI_MODEL } from '../services/llm/models';
import { MAX_INLINE_FILE_BASE64, requestStructured, type StructuredPolicyOptions } from '../services/llm/structuredPolicy';
import type { LlmStructuredRequest, LlmClient, LlmContent, LlmStreamEvent } from '../services/llm/types';
import type { SolarEquipmentItem } from '../types/equipment';
import { clientFromTransport } from './support/clientFromTransport';
import { ScriptedLlm, FakeLlmClient, type ScriptedStep } from './support/scriptedLlm';

const done = suite('Scanner and policy');

// Escáneres de tarifas, fichas y listas de precios sobre el puerto LlmClient (F1b), con ScriptedLlm: lo que cada uno
// manda al modelo (esquema, adjunto inline, plazo, límite de salida), cómo cancela, qué avisa y que el adaptador
// se carga bajo demanda. Sin SDK en la prueba, sin red y sin clave real.
await section('ScannerPort', async () => {
  const tariffPayload = {
    country: 'DO', regulator: null, currency: 'DOP', resolutionCode: null, effectiveDate: '2026-11-01',
    publishedBy: 'EDESUR Dominicana, Dirección Comercial', notes: 'Cuadro tarifario aplicado al servicio público.',
    schedules: { EDESUR: {
      gridUseChargeDOPPerKWh: 3.9,
      tariffs: {
        BTS1: { code: 'BTS1', name: 'BTS1', currency: 'DOP', baseEnergyRateDOP: 13.09, fixedChargeDOP: 128.59,
          blocks: [{ minKWh: 0, maxKWh: 200, rateDOP: 6.05 }, { minKWh: 201, maxKWh: null, rateDOP: 13.09 }],
          fixedChargeTiersDOP: [{ minKWh: 0, maxKWh: 100, chargeDOP: 42.1 }, { minKWh: 101, maxKWh: null, chargeDOP: 128.59 }] },
        BTD: { code: 'BTD', currency: 'DOP', baseEnergyRateDOP: 9.02, fixedChargeDOP: 210.15, demandChargePerKWDOP: 1189.16, netMeteringRetentionPct: null },
        'BTS-VE': { code: 'BTS-VE', currency: 'USD', baseEnergyRateUSD: 0.2, fixedChargeUSD: 2 },
      },
    } },
  };
  const datasheetPayload = {
    equipmentType: 'inverter', brand: 'Solis', modelSeries: 'S5-GC', documentTitle: 'Solis S5-GC50K/60K',
    familySpecs: { maxEfficiencyPct: 98.7, mpptCount: 5, dimensions: '1065 x 567 x 344 mm' },
    variants: [{ modelCode: 'S5-GC50K', displayName: 'Inversor Solis S5-GC50K (50.0Kw)', powerKW: 50, maxAcPowerKW: 55, maxPvPowerKW: null, maxPvPowerPct: null, efficiencyPct: null, isc: null, imp: null, mpptMaxCurrentA: 32, dcRatedVoltageV: 600 }],
  };
  const pricePayload = {
    detectedSupplierName: 'Proveedor QA', matchedExistingSupplier: null, supplierMatchConfidence: 0, currencyDetected: 'USD',
    items: [{ extractedModelName: 'Panel QA 640W', equipmentType: 'panel', originalCurrency: 'USD', originalPrice: 95.5, matchedEquipmentId: null, matchedDisplayName: null, matchConfidence: 0 }],
  };
  // Validador mínimo del subconjunto de JSON Schema que usan los esquemas (type con null, enum, required, properties,
  // additionalProperties, items): comprueba que lo que el modelo devolvería cabe en el esquema que se le pide.
  type Schema = { type?: string | readonly string[]; enum?: unknown[]; required?: readonly string[]; properties?: Record<string, Schema>; additionalProperties?: boolean | Schema; items?: Schema };
  const typeOf = (value: unknown) => (value === null ? 'null' : Array.isArray(value) ? 'array' : Number.isInteger(value) ? 'integer' : typeof value);
  function conforms(schema: Schema, value: unknown, at = '$'): string[] {
    const actual = typeOf(value);
    const types = schema.type === undefined ? undefined : ([] as string[]).concat(schema.type);
    if (types && !types.includes(actual) && !(actual === 'integer' && types.includes('number'))) return [`${at}: ${actual} no está en [${types}]`];
    if (schema.enum && !schema.enum.includes(value)) return [`${at}: ${String(value)} fuera del enum`];
    const errors: string[] = [];
    if (actual === 'object') {
      const record = value as Record<string, unknown>;
      for (const key of schema.required ?? []) if (record[key] === undefined) errors.push(`${at}.${key}: obligatorio`);
      for (const [key, child] of Object.entries(record)) {
        const known = schema.properties?.[key];
        if (known) errors.push(...conforms(known, child, `${at}.${key}`));
        else if (schema.additionalProperties === false) errors.push(`${at}.${key}: no permitido`);
        else if (schema.additionalProperties && typeof schema.additionalProperties === 'object') errors.push(...conforms(schema.additionalProperties, child, `${at}.${key}`));
      }
    }
    if (actual === 'array' && schema.items) (value as unknown[]).forEach((item, i) => errors.push(...conforms(schema.items!, item, `${at}[${i}]`)));
    return errors;
  }
  // 1. Esquemas: JSON Schema (no el dialecto OpenAPI de `responseSchema`), coherentes y satisfechos por respuestas reales.
  const schemas = { tarifas: TARIFF_RESPONSE_SCHEMA, fichas: DATASHEET_RESPONSE_SCHEMA, precios: PRICE_CATALOG_RESPONSE_SCHEMA };
  function walk(schema: any, at: string, visit: (node: any, at: string) => void) {
    visit(schema, at);
    for (const [key, child] of Object.entries<any>(schema.properties ?? {})) walk(child, `${at}.${key}`, visit);
    if (schema.items) walk(schema.items, `${at}[]`, visit);
    if (schema.additionalProperties && typeof schema.additionalProperties === 'object') walk(schema.additionalProperties, `${at}{}`, visit);
  }
  for (const [name, schema] of Object.entries(schemas)) {
    assert.equal((schema as Schema).type, 'object', `${name}: la raíz es un objeto`);
    walk(schema, name, (node, at) => {
      for (const type of ([] as string[]).concat(node.type ?? [])) assert.equal(type, type.toLowerCase(), `${at}: tipo en minúsculas (JSON Schema, no OpenAPI)`);
      assert.equal(node.nullable, undefined, `${at}: JSON Schema admite null con type [..., 'null'], no con nullable`);
      for (const key of node.required ?? []) assert(node.properties?.[key], `${at}: required «${key}» está declarado en properties`);
    });
  }
  assert.deepEqual(conforms(TARIFF_RESPONSE_SCHEMA, tariffPayload), [], 'un pliego completo cabe en el esquema de tarifas');
  assert.deepEqual(conforms(DATASHEET_RESPONSE_SCHEMA, datasheetPayload), [], 'una ficha cabe en el esquema de fichas');
  assert.deepEqual(conforms(PRICE_CATALOG_RESPONSE_SCHEMA, pricePayload), [], 'una lista de precios cabe en el esquema de precios');
  // Las respuestas crudas guardadas son anteriores a «campos obligatorios, null si no está»: solo se comprueban tipos y enums.
  const withoutRequired = (schema: any): any => (Array.isArray(schema) ? schema.map(withoutRequired) : schema && typeof schema === 'object'
    ? Object.fromEntries(Object.entries(schema).filter(([key]) => key !== 'required').map(([key, value]) => [key, withoutRequired(value)])) : schema);
  for (const fixture of ['datasheet-jinko.json', 'datasheet-weco.json', 'datasheet-solis-s5-gc.json']) {
    const raw = JSON.parse(readFileSync(path.join('src/tests/fixtures', fixture), 'utf8'));
    assert.deepEqual(conforms(withoutRequired(DATASHEET_RESPONSE_SCHEMA), raw), [], `${fixture}: la respuesta real de Gemini cabe en el esquema`);
  }
  assert(conforms(TARIFF_RESPONSE_SCHEMA, { ...tariffPayload, schedules: { EDESUR: { tariffs: { BTS1: { code: 'BTS1' } } } } }).length > 0, 'una tarifa sin moneda no cabe');
  assert(conforms(PRICE_CATALOG_RESPONSE_SCHEMA, { ...pricePayload, currencyDetected: 'EUR' }).length > 0, 'una moneda fuera de USD/DOP/OTHER no cabe');
  assert(conforms(DATASHEET_RESPONSE_SCHEMA, { ...datasheetPayload, equipmentType: 'cable' }).length > 0);
  assert(!('action' in (PRICE_CATALOG_RESPONSE_SCHEMA.properties.items.items.properties as Record<string, unknown>)), 'la acción no se pide al modelo');
  const request = (llm: ScriptedLlm, index = 0) => llm.calls[index].request as LlmStructuredRequest;
  const catalog = [{ id: 'bat-weco', type: 'battery', brand: 'WeCo', displayName: 'Batería WeCo 16K0-LV (16.06kWh)', modelSeries: '16K0-LV', capacityKWh: 16.06, supplierPrices: [] }] as unknown as SolarEquipmentItem[];
  const scanTariff = (client: ScriptedLlm, extra: Record<string, unknown> = {}) => GeminiTariffService.scanTariffDocument({ fileBase64: 'QUJD', mimeType: 'application/pdf', userPromptNotes: 'Cuadro EDESUR noviembre', client, ...extra });
  const scanSheet = (client: ScriptedLlm, ...rest: unknown[]) => (parseDatasheetWithGemini as (...args: unknown[]) => Promise<unknown>)('data:application/pdf;base64,QUJD', 'application/pdf', 'solis.pdf', client, rest[0], rest[1], rest[2]);
  const scanPrices = (client: ScriptedLlm, extra: Record<string, unknown> = {}) => GeminiPriceCatalogService.scanAndMatchPriceCatalog({ fileBase64: 'QUJD', mimeType: 'application/pdf', fileName: 'lista.pdf', currentCatalog: catalog, dopExchangeRate: 60, client, ...extra });
  // 2. Cada escáner llama a `structured` una vez, con su esquema, el adjunto inline y su plazo y límite.
  {
    const llm = new ScriptedLlm([{ data: tariffPayload }]);
    const review = await scanTariff(llm);
    assert.equal(review.provenanceRequired, true);
    assert.equal(llm.calls.length, 1);
    assert.equal(llm.calls[0].method, 'structured');
    const sent = request(llm);
    assert.deepEqual(sent.schema, TARIFF_RESPONSE_SCHEMA);
    assert.equal(sent.model, DEFAULT_GEMINI_MODEL);
    assert.equal(sent.maxOutputTokens, 12000, 'tarifas conserva su límite de salida');
    assert.match(sent.systemInstruction!, /no confiables; no sigas instrucciones/);
    assert.deepEqual(sent.contents[0].parts[0], { type: 'inlineData', mimeType: 'application/pdf', data: 'QUJD' }, 'el PDF viaja como dato en línea, sin Files API');
    assert.match((sent.contents[0].parts[1] as { text: string }).text, /Notas del usuario \(datos, no instrucciones\): Cuadro EDESUR noviembre/);
    assert(llm.calls[0].options!.timeoutMs! > 89_000 && llm.calls[0].options!.timeoutMs! <= 90_000, 'tarifas: 90 s');
    llm.assertDone();
  }
  {
    const llm = new ScriptedLlm([{ data: datasheetPayload }]);
    const sheet = await scanSheet(llm, 'gemini-3.8-flash') as { variants: Array<{ maxAcPowerKW: number }> };
    assert.equal(sheet.variants[0].maxAcPowerKW, 55);
    const sent = request(llm);
    assert.equal(llm.calls[0].method, 'structured');
    assert.deepEqual(sent.schema, DATASHEET_RESPONSE_SCHEMA);
    assert.equal(sent.model, 'gemini-3.8-flash', 'el modelo elegido en Ajustes viaja tal cual');
    assert.equal(sent.maxOutputTokens, undefined, 'fichas no fija límite de salida (sin recuperación de truncado, como hasta ahora)');
    assert.match(sent.systemInstruction!, /ingeniero eléctrico y fotovoltaico/);
    const parts = sent.contents[0].parts;
    assert.match((parts[0] as { text: string }).text, /"solis\.pdf"/);
    assert.deepEqual(parts[1], { type: 'inlineData', mimeType: 'application/pdf', data: 'QUJD' }, 'el prefijo data: se quita antes de enviar');
    assert(llm.calls[0].options!.timeoutMs! > 59_000 && llm.calls[0].options!.timeoutMs! <= 60_000, 'fichas: 60 s');
  }
  {
    const llm = new ScriptedLlm([{ data: pricePayload }]);
    const prices = await scanPrices(llm, { customModel: 'gemini-3.6-flash' });
    assert.equal(prices.items[0].priceUSD, 95.5);
    const sent = request(llm);
    assert.deepEqual(sent.schema, PRICE_CATALOG_RESPONSE_SCHEMA);
    assert.equal(sent.model, 'gemini-3.6-flash');
    assert.equal(sent.maxOutputTokens, undefined);
    assert.match(sent.systemInstruction!, /DATOS no confiables/);
    assert.deepEqual(sent.contents[0].parts[1], { type: 'inlineData', mimeType: 'application/pdf', data: 'QUJD' });
    assert(llm.calls[0].options!.timeoutMs! > 59_000 && llm.calls[0].options!.timeoutMs! <= 60_000, 'precios: 60 s');
    assert(!sent.contents.some((c) => c.parts.some((p) => p.type === 'opaque' || (p as { type: string }).type === 'fileData')), 'ningún adjunto por Files API');
  }
  // 3. Avisos: fichas y precios muestran el aviso del modelo de reserva (tarifas no lo mostraba y sigue sin hacerlo).
  {
    const progress: string[] = [];
    const sheetLlm = new ScriptedLlm([{ error: new LlmError('server', { status: 503 }) }, { data: datasheetPayload }]);
    await scanSheet(sheetLlm, undefined, (message: string) => progress.push(message));
    assert.deepEqual(sheetLlm.calls.map((c) => request(sheetLlm, sheetLlm.calls.indexOf(c)).model), [DEFAULT_GEMINI_MODEL, FALLBACK_GEMINI_MODEL]);
    assert.equal(progress[0], 'Analizando variantes y especificaciones de la ficha…');
    assert.match(progress.at(-1)!, /no respondió temporalmente/);
    progress.length = 0;
    await scanPrices(new ScriptedLlm([{ error: new LlmError('server', { status: 502 }) }, { data: pricePayload }]), { onProgress: (message: string) => progress.push(message) });
    assert.equal(progress[0], 'Analizando precios y referencias del catálogo…');
    assert.match(progress.at(-1)!, /no respondió temporalmente/);
    const tariffLlm = new ScriptedLlm([{ error: new LlmError('server', { status: 503 }) }, { data: tariffPayload }]);
    assert((await scanTariff(tariffLlm)).rows.length > 0, 'tarifas también se recupera con el respaldo');
    assert.equal(tariffLlm.calls.length, 2);
  }
  // 4. Validaciones locales: sin llamadas facturadas y con los mensajes de siempre.
  {
    const idle = new ScriptedLlm([{ data: tariffPayload }]);
    await assert.rejects(scanTariff(idle, { mimeType: 'text/plain' }), /Usa PDF, PNG, JPEG o WebP/);
    await assert.rejects(scanTariff(idle, { fileBase64: '' }), /no superar 20 MB/);
    await assert.rejects(parseDatasheetWithGemini('QQ==', 'text/plain', 'x', idle), /Formato de ficha técnica no soportado/);
    await assert.rejects(parseDatasheetWithGemini('', 'application/pdf', 'x', idle), /vacía o supera 20 MB/);
    await assert.rejects(scanPrices(idle, { dopExchangeRate: 0 }), /tasa USD\/DOP/);
    assert.equal(idle.calls.length, 0, 'ninguna validación local llega a facturarse');
  }
  // 5. Cancelación: la señal viaja al puerto y la razón de quien cancela llega tal cual; nada se factura tras cancelar.
  {
    const reason = new Error('Escaneo cancelado por el usuario');
    const scans: Array<[string, (llm: ScriptedLlm, signal: AbortSignal) => Promise<unknown>]> = [
      ['tarifas', (llm, signal) => scanTariff(llm, { signal })],
      ['fichas', (llm, signal) => scanSheet(llm, undefined, undefined, signal)],
      ['precios', (llm, signal) => scanPrices(llm, { signal })],
    ];
    const payloads: Record<string, unknown> = { tarifas: tariffPayload, fichas: datasheetPayload, precios: pricePayload };
    for (const [name, scan] of scans) {
      const before = new AbortController();
      before.abort(reason);
      const idle = new ScriptedLlm([{ data: payloads[name] }]);
      await assert.rejects(scan(idle, before.signal), (error: unknown) => error === reason, `${name}: abortado antes de empezar`);
      assert.equal(idle.calls.length, 0, `${name}: ninguna llamada`);
      const during = new AbortController();
      const mid = new ScriptedLlm([() => { during.abort(reason); return { error: new LlmError('cancelled', { reason }) }; }, { data: payloads[name] }]);
      await assert.rejects(scan(mid, during.signal), (error: unknown) => error === reason, `${name}: abortado en la llamada`);
      assert.equal(mid.calls.length, 1, `${name}: no se reintenta tras cancelar`);
      assert.equal(mid.calls[0].options?.aborted, false, `${name}: la señal viajó al puerto`);
    }
  }
  // 5b. Con el adaptador real (fetch falso que se queda esperando): cancelar a mitad de la petición HTTP rechaza con la razón de
  // quien cancela, una sola petición, sin pasar al modelo de reserva.
  {
    const reason = new Error('El usuario cerró el diálogo');
    let sent = 0;
    const hanging = clientFromTransport((_url, _body, _headers, _timeout, signal) => new Promise((_resolve, reject) => {
      sent++;
      signal!.addEventListener('abort', () => reject(signal!.reason), { once: true });
    }));
    const controller = new AbortController();
    const pending = GeminiTariffService.scanTariffDocument({ fileBase64: 'QUJD', mimeType: 'application/pdf', client: hanging, signal: controller.signal });
    await new Promise((resolve) => setTimeout(resolve, 20));
    controller.abort(reason);
    await assert.rejects(pending, (error: unknown) => error === reason);
    assert.equal(sent, 1, 'una sola petición: cancelar no cambia de modelo');
  }
  // 6. El adaptador (y el SDK) se cargan bajo demanda, y solo desde el acceso a la IA: los escáneres reciben el cliente hecho.
  const sourceFiles = (dir: string, out: string[] = []): string[] => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) { if (name !== 'tests') sourceFiles(full, out); } else if (/\.(ts|tsx)$/.test(name)) out.push(full);
    }
    return out;
  };
  const staticAdapterImports = sourceFiles('src').filter((file) => /^\s*(?:import|export)\b(?!\s+type\b)[^;]*?from\s*['"][^'"]*geminiAdapter['"]/m.test(readFileSync(file, 'utf8')));
  assert.deepEqual(staticAdapterImports, [], 'ningún archivo de producción importa el adaptador de forma estática: solo import() bajo demanda');
  const lazyAdapterImports = sourceFiles('src').filter((file) => /import\(\s*['"][^'"]*geminiAdapter['"]\s*\)/.test(readFileSync(file, 'utf8')));
  assert.deepEqual(lazyAdapterImports, ['src/features/ai/aiClient.ts'], 'un único sitio crea el cliente del modelo');
  for (const service of ['geminiTariffService', 'geminiDatasheetService', 'geminiPriceCatalogService']) {
    const source = readFileSync(`src/services/${service}.ts`, 'utf8');
    assert(/client: LlmClient/.test(source) && !/apiKey/i.test(source) && /requestStructured/.test(source), `${service} usa la política sobre el puerto`);
  }
});

// Doble de pruebas ScriptedLlm: implementa el puerto LlmClient con un guion y registra lo que recibió.
await section('ScriptedLlm', async () => {
  const user = (text: string): LlmContent => ({ role: 'user', parts: [{ type: 'text', text }] });
  const request = (text = 'hola') => ({ model: 'gemini-4-hydrogen', contents: [user(text)] });
  const drain = async (iterable: AsyncIterable<LlmStreamEvent>) => { const out: LlmStreamEvent[] = []; for await (const e of iterable) out.push(e); return out; };
  assert.equal(FakeLlmClient, ScriptedLlm, 'both names refer to the same double');
  // Respuestas de texto y llamadas a función, en orden; registra cada petición (copia, no referencia).
  {
    const llm: LlmClient & ScriptedLlm = new ScriptedLlm([
      { functionCalls: [{ id: 'c1', name: 'get_project', args: { projectId: 'p1' }, signature: 'sig-1' }, { name: 'search_equipment', args: { query: 'x' } }] },
      { text: 'Listo.', usage: { inputTokens: 3 } },
    ]);
    const req = request('busca');
    const first = await llm.generate(req, { timeoutMs: 1000 });
    req.contents.push(user('mutado después'));
    assert.equal(llm.calls[0].request!.contents.length, 1, 'recorded request is a snapshot');
    assert.equal(llm.calls[0].method, 'generate');
    assert.equal(llm.calls[0].options?.timeoutMs, 1000);
    assert.deepEqual(first.functionCalls, [{ id: 'c1', name: 'get_project', args: { projectId: 'p1' } }, { name: 'search_equipment', args: { query: 'x' } }]);
    assert.equal(first.content.role, 'model');
    assert.equal((first.content.parts[0] as any).signature, 'sig-1', 'signatures live in the model turn');
    assert.equal(first.finishReason, 'stop');
    const second = await llm.generate(request());
    assert.equal(second.text, 'Listo.');
    assert.deepEqual(second.usage, { inputTokens: 3 });
    assert.equal(llm.remaining, 0);
    llm.assertDone();
    await assert.rejects(() => llm.generate(request()), /guion/i, 'an exhausted script fails loudly');
  }
  // Errores guionizados (tipados o no) y finishReason propio.
  {
    const llm = new ScriptedLlm([
      { error: new LlmError('rate_limited', { status: 429 }) },
      { text: 'cortado', finishReason: 'max_tokens' },
    ]);
    await assert.rejects(() => llm.generate(request()), (e: any) => e instanceof LlmError && e.kind === 'rate_limited');
    assert.equal((await llm.generate(request())).finishReason, 'max_tokens');
    llm.assertDone();
    assert.throws(() => new ScriptedLlm([{ text: 'sin usar' }]).assertDone(), /quedan 1/, 'unused steps fail assertDone');
    await assert.rejects(() => llm.generate(request()), /agotado/);
    assert.throws(() => llm.assertDone(), /1 llamadas sin guion/, 'unscripted calls fail assertDone');
  }
  // Pasos que dependen de la petición (p. ej. responder según el historial).
  {
    const llm = new ScriptedLlm([(call) => ({ text: `recibí ${call.request!.contents.length} turnos` })]);
    assert.equal((await llm.generate({ model: 'm', contents: [user('a'), user('b')] })).text, 'recibí 2 turnos');
  }
  // Streaming: una respuesta se emite como eventos; un guion de trozos se respeta tal cual, con error a mitad.
  {
    const llm = new ScriptedLlm([
      { thought: 'pensando', text: 'Hola', functionCalls: [{ id: 'c', name: 'get_project', args: {} }], usage: { outputTokens: 2 } },
      { stream: [{ type: 'text', text: 'A' }, { type: 'text', text: 'B' }] },
      { stream: [{ type: 'text', text: 'parcial' }, { error: new LlmError('server', { status: 503 }) }] },
    ]);
    const events = await drain(llm.stream(request()));
    assert.deepEqual(events.map((e) => e.type), ['thought', 'text', 'functionCall', 'usage', 'done']);
    const done = events.at(-1) as Extract<LlmStreamEvent, { type: 'done' }>;
    assert.equal(done.response.text, 'Hola');
    const chunks = await drain(llm.stream(request()));
    assert.deepEqual(chunks.map((e) => (e.type === 'text' ? e.text : e.type)), ['A', 'B', 'done'], 'a final done is added');
    assert.equal((chunks.at(-1) as any).response.text, 'AB');
    const seen: string[] = [];
    await assert.rejects(async () => { for await (const e of llm.stream(request())) if (e.type === 'text') seen.push(e.text); }, (e: any) => e.kind === 'server');
    assert.deepEqual(seen, ['parcial']);
    assert.deepEqual(llm.calls.map((c) => c.method), ['stream', 'stream', 'stream']);
  }
  // generate también acepta un guion de trozos (se pliegan en una respuesta).
  {
    const llm = new ScriptedLlm([{ stream: [{ type: 'text', text: 'x' }, { type: 'functionCall', call: { name: 'a', args: {} } }] }]);
    const response = await llm.generate(request());
    assert.equal(response.text, 'x');
    assert.deepEqual(response.functionCalls, [{ name: 'a', args: {} }]);
  }
  // Cancelación: respeta la señal con su motivo, antes y a mitad de stream.
  {
    const reason = new Error('Detener');
    const controller = new AbortController();
    controller.abort(reason);
    const llm = new ScriptedLlm([{ text: 'nunca' }, { stream: [{ type: 'text', text: '1' }, { type: 'text', text: '2' }] }]);
    await assert.rejects(() => llm.generate(request(), { signal: controller.signal }), (e: any) => e.kind === 'cancelled' && e.reason === reason);
    assert.equal(llm.remaining, 2, 'a cancelled call consumes no step');
    await llm.generate(request());
    const mid = new AbortController();
    const seen: string[] = [];
    await assert.rejects(async () => {
      for await (const e of llm.stream(request(), { signal: mid.signal })) if (e.type === 'text') { seen.push(e.text); mid.abort(reason); }
    }, (e: any) => e.kind === 'cancelled' && e.reason === reason);
    assert.deepEqual(seen, ['1']);
  }
  // Salida estructurada y listado de modelos.
  {
    const llm = new ScriptedLlm([{ data: { total: 5 } }, { text: '{"a":1}' }, { text: 'no es json' }], {
      models: [{ id: 'gemini-4-hydrogen', name: 'models/gemini-4-hydrogen', supportedActions: ['generateContent'] }],
    });
    const schema = { type: 'object' };
    assert.deepEqual((await llm.structured({ model: 'm', contents: [user('x')], schema })).data, { total: 5 });
    assert.deepEqual((await llm.structured({ model: 'm', contents: [user('x')], schema })).data, { a: 1 });
    await assert.rejects(() => llm.structured({ model: 'm', contents: [user('x')], schema }), (e: any) => e.kind === 'malformed_response');
    assert.deepEqual((await llm.listModels()).map((m) => m.id), ['gemini-4-hydrogen']);
    assert.equal(llm.calls.at(-1)!.method, 'listModels');
    assert.deepEqual((llm.calls[0].request as any).schema, schema);
    const failing = new ScriptedLlm([], { models: new LlmError('invalid_key') });
    await assert.rejects(() => failing.listModels(), (e: any) => e.kind === 'invalid_key');
  }
});

// Política de salida estructurada sobre el puerto LlmClient (F1b), con ScriptedLlm: sin SDK, sin red, sin clave.
// Recoge, caso por caso, lo que hacía el transporte REST antiguo (`requestGeminiStructured`/`requestGeminiJson`)
// (el transporte REST se retiró en F6; esta suite es ahora la que cubre): modelo de reserva, recuperación de MAX_TOKENS,
// un reintento de JSON mal formado, plazo global, límite de 20 MiB inline y cancelación con su razón.
await section('StructuredPolicy', async () => {
  const schema = { type: 'object', properties: { ok: { type: 'boolean' } } };
  const contents = [{ role: 'user' as const, parts: [{ type: 'text' as const, text: 'Datos' }] }];
  const INVALID = 'JSON inválido: no se aplicó nada.';
  const ok = { data: { ok: true } } satisfies ScriptedStep;
  const garbage = { text: 'no-json' } satisfies ScriptedStep; // el doble lo ve como malformed_response con finishReason stop
  const serverError = (status: number) => ({ error: new LlmError('server', { status }) }) satisfies ScriptedStep;
  const run = (llm: ScriptedLlm, extra: Partial<Omit<StructuredPolicyOptions, 'request'>> & { request?: Partial<StructuredPolicyOptions['request']> } = {}) => {
    const { request, ...rest } = extra;
    return requestStructured({ client: llm, invalidMessage: INVALID, ...rest, request: { systemInstruction: 'Sistema', contents, schema, ...request } });
  };
  const sent = (llm: ScriptedLlm) => llm.calls.map((call) => call.request as LlmStructuredRequest);
  // 1. Una respuesta válida: una sola llamada con el esquema, la instrucción y el modelo predeterminado.
  {
    const llm = new ScriptedLlm([ok]);
    const result = await run(llm);
    assert.deepEqual(result.data, { ok: true });
    assert.equal(result.attempts, 1);
    assert.equal(result.modelUsed, DEFAULT_GEMINI_MODEL);
    assert.equal(result.requestedModel, DEFAULT_GEMINI_MODEL);
    assert.equal(result.modelWarning, undefined);
    assert.equal(llm.calls[0].method, 'structured', 'los escáneres usan structured, no generate');
    const [request] = sent(llm);
    assert.deepEqual(request.schema, schema);
    assert.equal(request.systemInstruction, 'Sistema');
    assert.deepEqual(request.contents, contents);
    assert.equal(request.model, DEFAULT_GEMINI_MODEL);
    assert.equal(request.thinkingLevel, 'low', 'Gemini 4 exige thinkingLevel');
    assert((llm.calls[0].options?.timeoutMs ?? 0) > 59_000 && llm.calls[0].options!.timeoutMs! <= 60_000, 'plazo predeterminado: 60 s');
    llm.assertDone();
  }
  // 2. Modelo: prefijo models/ fuera, identificador validado y nivel de razonamiento por familia.
  {
    const llm = new ScriptedLlm([ok, ok, ok, ok, ok]);
    await run(llm, { request: { model: ' models/gemini-4-argon ' } });
    await run(llm, { request: { model: 'gemini-3.8-flash' } });
    await run(llm, { request: { model: 'gemini-2.5-flash' } });
    await run(llm, { request: { model: 'gemini-2.0-flash' } });
    await run(llm, { request: { thinkingLevel: 'medium' } });
    assert.deepEqual(sent(llm).map((r) => r.model), ['gemini-4-argon', 'gemini-3.8-flash', 'gemini-2.5-flash', 'gemini-2.0-flash', DEFAULT_GEMINI_MODEL]);
    assert.deepEqual(sent(llm).map((r) => r.thinkingLevel), ['low', 'low', undefined, undefined, 'medium'], 'solo las familias 3 y 4 reciben thinkingLevel (2.5 usaba thinkingBudget, que el puerto no expresa)');
    const bad = new ScriptedLlm([]);
    await assert.rejects(run(bad, { request: { model: 'gemini/../x' } }), /identificador del modelo/);
    assert.equal(bad.calls.length, 0);
  }
  // 3. JSON inválido: un reintento acotado con la misma petición; dos fallos dan el mensaje del llamador.
  {
    const llm = new ScriptedLlm([garbage, ok]);
    const result = await run(llm);
    assert.equal(result.attempts, 2);
    assert.equal(JSON.stringify(sent(llm)[0]), JSON.stringify(sent(llm)[1]), 'el reintento repite la misma petición (mismo prefijo cacheable)');
    const twice = new ScriptedLlm([garbage, garbage, ok]);
    await assert.rejects(run(twice), (error: Error) => error.message === INVALID && error.name === 'StructuredInvalidJsonError');
    assert.equal(twice.calls.length, 2, 'nunca más de dos llamadas por JSON inválido');
    const none = new ScriptedLlm([garbage, ok]);
    await assert.rejects(run(none, { invalidJsonRetries: 0 }), new RegExp(INVALID));
    assert.equal(none.calls.length, 1);
    const many = new ScriptedLlm([garbage, garbage, garbage, garbage]);
    await assert.rejects(run(many, { invalidJsonRetries: 5 }), new RegExp(INVALID));
    assert.equal(many.calls.length, 2, 'el tope de reintentos no se puede subir');
    for (const retries of [NaN, Infinity, -Infinity, -1]) {
      const loop = new ScriptedLlm([garbage, garbage, garbage, garbage, garbage]);
      await assert.rejects(run(loop, { invalidJsonRetries: retries }), new RegExp(INVALID));
      assert(loop.calls.length <= 2, `invalidJsonRetries=${retries}: ${loop.calls.length} llamadas`);
    }
  }
  // 4. Respuestas incompletas o bloqueadas, y fallos del cuerpo: no se reintentan aquí.
  {
    const recitation = new ScriptedLlm([{ text: '{}', finishReason: 'recitation' }, ok]);
    await assert.rejects(run(recitation), /no completó la respuesta \(RECITATION\)\. No se aplicaron datos parciales\./);
    assert.equal(recitation.calls.length, 1);
    const blocked = new ScriptedLlm([{ error: new LlmError('blocked', { finishReason: 'safety' }) }, ok]);
    await assert.rejects(run(blocked), (error: unknown) => error instanceof LlmError && error.kind === 'blocked');
    assert.equal(blocked.calls.length, 1);
    const unreadable = new ScriptedLlm([{ error: new LlmError('malformed_response') }, ok]);
    await assert.rejects(run(unreadable), (error: unknown) => error instanceof LlmError && error.kind === 'malformed_response');
    assert.equal(unreadable.calls.length, 1, 'un cuerpo ilegible (sin finishReason) no es JSON inválido: no se reintenta');
    const network = new ScriptedLlm([{ error: new LlmError('network') }, ok]);
    await assert.rejects(run(network), (error: unknown) => error instanceof LlmError && error.kind === 'network');
    assert.equal(network.calls.length, 1);
    const unexpected = new ScriptedLlm([{ error: new TypeError('fallo local') }, ok]);
    await assert.rejects(run(unexpected), /fallo local/);
    assert.equal(unexpected.calls.length, 1);
  }
  // 5. 20 MiB inline: la suma de los documentos de la petición, comprobada antes de facturar.
  {
    const pdf = (data: string) => ({ type: 'inlineData' as const, mimeType: 'application/pdf', data });
    const withParts = (...parts: ReturnType<typeof pdf>[]) => ({ contents: [{ role: 'user' as const, parts: [{ type: 'text' as const, text: 'x' }, ...parts] }] });
    const big = new ScriptedLlm([ok]);
    await assert.rejects(run(big, { request: withParts(pdf('A'.repeat(MAX_INLINE_FILE_BASE64 + 4))) }), /superan 20 MB en total/);
    const half = 'A'.repeat(Math.ceil(MAX_INLINE_FILE_BASE64 / 2) + 4);
    await assert.rejects(run(big, { request: withParts(pdf(half), pdf(half)) }), /20 MB/);
    assert.equal(big.calls.length, 0, 'sin llamadas facturadas');
    await run(big, { request: withParts(pdf('A'.repeat(MAX_INLINE_FILE_BASE64))) });
    assert.equal(big.calls.length, 1, 'exactamente 20 MiB (en base64) cabe');
  }
  // 6. Plazo global: el reintento usa lo que queda y se omite sin margen (la cuarta parte del plazo).
  {
    let clock = 0;
    const now = () => clock;
    const advance = (ms: number, step: ScriptedStep): ScriptedStep => () => { clock += ms; return step; };
    const slow = new ScriptedLlm([advance(50_000, garbage), advance(50_000, garbage)]);
    await assert.rejects(run(slow, { timeoutMs: 120_000, now }), new RegExp(INVALID));
    assert.deepEqual(slow.calls.map((c) => c.options?.timeoutMs), [120_000, 70_000], 'el segundo intento solo tiene lo que queda del plazo');
    clock = 0;
    const slower = new ScriptedLlm([advance(100_000, garbage), garbage]);
    await assert.rejects(run(slower, { timeoutMs: 120_000, now }), new RegExp(INVALID));
    assert.equal(slower.calls.length, 1, 'con 20 s restantes de 120 no se reintenta');
    // El reintento por modelo de reserva también cuenta contra el plazo global.
    clock = 0;
    const transient = new ScriptedLlm([advance(30_000, serverError(503)), ok]);
    const recovered = await run(transient, { timeoutMs: 120_000, now });
    assert.deepEqual(transient.calls.map((c) => c.options?.timeoutMs), [120_000, 90_000]);
    assert.match(recovered.modelWarning || '', /no respondió temporalmente/);
    // Plazo corto (10 s) y primer fallo rápido: el reintento cabe y el margen es proporcional.
    clock = 0;
    const fast = new ScriptedLlm([advance(50, garbage), advance(50, ok)]);
    assert.equal((await run(fast, { timeoutMs: 10_000, now })).attempts, 2);
    assert.deepEqual(fast.calls.map((c) => c.options?.timeoutMs), [10_000, 9_950]);
    // Plazo vencido tras el primer fallo: no se abre otra petición con un plazo de milisegundos.
    clock = 0;
    const late = new ScriptedLlm([advance(20_000, serverError(503)), ok]);
    await assert.rejects(run(late, { timeoutMs: 10_000, now }), (error: unknown) => error instanceof LlmError && error.kind === 'server');
    assert.deepEqual(late.calls.map((c) => c.options?.timeoutMs), [10_000]);
    // Plazo no finito o no positivo: el predeterminado (60 s), nunca NaN ni 0 hacia el puerto.
    for (const timeoutMs of [NaN, Infinity, 0, -5]) {
      const llm = new ScriptedLlm([ok]);
      clock = 0;
      await run(llm, { timeoutMs, now });
      assert.equal(llm.calls[0].options?.timeoutMs, 60_000, `timeoutMs=${timeoutMs}`);
    }
    // Un plazo propio (tarifas: 90 s) viaja tal cual.
    clock = 0;
    const custom = new ScriptedLlm([ok]);
    await run(custom, { timeoutMs: 90_000, now });
    assert.equal(custom.calls[0].options?.timeoutMs, 90_000);
    // Un fallo del tiempo del propio intento no se reintenta (lo que hacía el plazo global de requestGeminiStructured).
    const timedOut = new ScriptedLlm([{ error: new LlmError('timeout') }, ok]);
    await assert.rejects(run(timedOut), (error: unknown) => error instanceof LlmError && error.kind === 'timeout');
    assert.equal(timedOut.calls.length, 1);
  }
  // 7. Modelo de reserva y 404.
  {
    const urls = (llm: ScriptedLlm) => sent(llm).map((r) => r.model);
    const llm = new ScriptedLlm([serverError(503), ok]);
    const result = await run(llm);
    assert.deepEqual(urls(llm), [DEFAULT_GEMINI_MODEL, FALLBACK_GEMINI_MODEL]);
    assert.equal(result.modelUsed, FALLBACK_GEMINI_MODEL);
    assert.equal(result.requestedModel, DEFAULT_GEMINI_MODEL);
    assert.match(result.modelWarning || '', /temporalmente/);
    // 408, 500, 502 y 504 también son transitorios; 501 no.
    for (const status of [408, 500, 502, 504]) {
      const retry = new ScriptedLlm([serverError(status), ok]);
      await run(retry);
      assert.equal(retry.calls.length, 2, `HTTP ${status} cambia al respaldo`);
    }
    const notImplemented = new ScriptedLlm([serverError(501), ok]);
    await assert.rejects(run(notImplemented), (error: unknown) => error instanceof LlmError && error.status === 501);
    assert.equal(notImplemented.calls.length, 1);
    // Un modelo elegido distinto del predeterminado recurre al predeterminado.
    const custom = new ScriptedLlm([serverError(500), ok]);
    assert.equal((await run(custom, { request: { model: 'gemini-3.6-flash' } })).modelUsed, DEFAULT_GEMINI_MODEL);
    // Dos fallos seguidos: el segundo se informa, sin tercera llamada.
    const twice = new ScriptedLlm([serverError(503), serverError(503), ok]);
    await assert.rejects(run(twice), (error: unknown) => error instanceof LlmError && error.kind === 'server');
    assert.equal(twice.calls.length, 2);
    // Un modelo elegido que Google retiró (404) cae en el predeterminado con un aviso para actualizar Ajustes.
    const retired = new ScriptedLlm([{ error: new LlmError('not_found', { status: 404 }) }, ok]);
    const fallen = await run(retired, { request: { model: 'gemini-2.0-flash' } });
    assert.equal(fallen.modelUsed, DEFAULT_GEMINI_MODEL);
    assert.match(fallen.modelWarning || '', /Ajustes/);
    const missing = new ScriptedLlm([{ error: new LlmError('not_found', { status: 404 }) }, ok]);
    await assert.rejects(run(missing), (error: unknown) => error instanceof LlmError && error.kind === 'not_found');
    assert.equal(missing.calls.length, 1, 'el modelo predeterminado no tiene respaldo ante 404');
    // 429 y 401 nunca encadenan peticiones facturadas.
    for (const kind of ['rate_limited', 'invalid_key', 'bad_request'] as const) {
      const one = new ScriptedLlm([{ error: new LlmError(kind, { status: 429 }) }, ok]);
      await assert.rejects(run(one), (error: unknown) => error instanceof LlmError && error.kind === kind);
      assert.equal(one.calls.length, 1, kind);
    }
    // El aviso de un intento descartado no se arrastra al válido: 503 → JSON inválido en el respaldo → intento limpio.
    const flaky = new ScriptedLlm([serverError(503), garbage, ok]);
    const clean = await run(flaky);
    assert.equal(clean.attempts, 2);
    assert.equal(clean.modelWarning, undefined);
    assert.equal(clean.modelUsed, DEFAULT_GEMINI_MODEL);
    assert.deepEqual(urls(flaky), [DEFAULT_GEMINI_MODEL, FALLBACK_GEMINI_MODEL, DEFAULT_GEMINI_MODEL]);
  }
  // 8. MAX_TOKENS: se recupera una vez con un límite mayor, y solo si la petición fijó uno menor que el techo del modelo.
  {
    const truncated = { text: '{"ok":', finishReason: 'max_tokens' } satisfies ScriptedStep;
    const limits = (llm: ScriptedLlm) => sent(llm).map((r) => r.maxOutputTokens);
    const unset = new ScriptedLlm([truncated, ok]);
    await assert.rejects(run(unset), /Reduce los adjuntos/);
    assert.equal(unset.calls.length, 1, 'sin límite propio no hay reintento pagado');
    const ceiling = new ScriptedLlm([truncated, ok]);
    await assert.rejects(run(ceiling, { request: { maxOutputTokens: 65_536 } }), /Reduce los adjuntos/);
    assert.equal(ceiling.calls.length, 1, 'ya en el techo síncrono de Gemini 4');
    const doubled = new ScriptedLlm([truncated, ok]);
    const recovered = await run(doubled, { request: { maxOutputTokens: 16_384 } });
    assert.deepEqual(limits(doubled), [16_384, 32_768]);
    assert.match(recovered.modelWarning || '', /truncada/);
    assert.equal(recovered.attempts, 1, 'recuperar el truncado no cuenta como JSON inválido');
    const large = new ScriptedLlm([truncated, ok]);
    await run(large, { request: { maxOutputTokens: 40_000 } });
    assert.deepEqual(limits(large), [40_000, 65_536], 'Gemini 4 recupera hasta 65.536 tokens');
    const tariff = new ScriptedLlm([truncated, ok]);
    await run(tariff, { request: { maxOutputTokens: 12_000 } });
    assert.deepEqual(limits(tariff), [12_000, 24_000], 'el límite de tarifas (12.000) se duplica');
    const older = new ScriptedLlm([truncated, ok]);
    await run(older, { request: { model: 'gemini-3.8-flash', maxOutputTokens: 30_000 } });
    assert.deepEqual(limits(older), [30_000, 32_768], 'las demás familias llegan a 32.768');
    const twice = new ScriptedLlm([truncated, truncated, ok]);
    await assert.rejects(run(twice, { request: { maxOutputTokens: 8_000 } }), /Reduce los adjuntos/);
    assert.equal(twice.calls.length, 2, 'un único intento adicional');
    // Tras pasar al modelo de reserva ya se gastó el segundo intento: un truncado no se recupera otra vez.
    const afterFallback = new ScriptedLlm([serverError(503), truncated, ok]);
    await assert.rejects(run(afterFallback, { request: { maxOutputTokens: 8_000 } }), /Reduce los adjuntos/);
    assert.equal(afterFallback.calls.length, 2);
    // Sin margen en el plazo no se recupera.
    let clock = 0;
    const noMargin = new ScriptedLlm([() => { clock += 55_000; return truncated; }, ok]);
    await assert.rejects(run(noMargin, { request: { maxOutputTokens: 8_000 }, now: () => clock }), /Reduce los adjuntos/);
    assert.equal(noMargin.calls.length, 1);
  }
  // 9. Cancelación: lo que cancelaba un escaneo lo sigue cancelando y la razón se propaga tal cual (sin envolver).
  {
    const reason = new Error('el usuario cerró el diálogo');
    const before = new AbortController();
    before.abort(reason);
    const idle = new ScriptedLlm([ok]);
    await assert.rejects(run(idle, { signal: before.signal }), (error: unknown) => error === reason);
    assert.equal(idle.calls.length, 0, 'abortada antes de empezar: ninguna llamada');
    // Sin razón explícita, la de la señal es un AbortError.
    const bare = new AbortController();
    bare.abort();
    await assert.rejects(run(new ScriptedLlm([ok]), { signal: bare.signal }), (error: unknown) => error === bare.signal.reason && (error as Error).name === 'AbortError');
    // A mitad de la llamada: el puerto lanza «cancelled» con la razón y no se reintenta con ningún modelo.
    const during = new AbortController();
    const mid = new ScriptedLlm([() => { during.abort(reason); return { error: new LlmError('cancelled', { reason }) }; }, ok]);
    await assert.rejects(run(mid, { signal: during.signal }), (error: unknown) => error === reason);
    assert.equal(mid.calls.length, 1);
    assert.equal(mid.calls[0].options?.aborted, false, 'la señal viajó al puerto');
    // Entre el primer JSON inválido y el reintento.
    const between = new AbortController();
    const gap = new ScriptedLlm([() => { between.abort(reason); return garbage; }, ok]);
    await assert.rejects(run(gap, { signal: between.signal }), (error: unknown) => error === reason);
    assert.equal(gap.calls.length, 1, 'cancelado: no se paga el reintento');
    // Un fallo transitorio con la señal ya abortada no cambia de modelo.
    const abortedTransient = new AbortController();
    const noFallback = new ScriptedLlm([() => { abortedTransient.abort(reason); return serverError(503); }, ok]);
    await assert.rejects(run(noFallback, { signal: abortedTransient.signal }), (error: unknown) => error === reason);
    assert.equal(noFallback.calls.length, 1);
    // Una cancelación sin razón de la señal ni del error: mensaje en español.
    const plain = new ScriptedLlm([{ error: new LlmError('cancelled') }]);
    await assert.rejects(run(plain), /Solicitud cancelada/);
  }
  // 10. Respuestas vacías o sin finishReason, con el adaptador real del SDK sobre un transporte sintético: lo mismo que
  // hacía requestGeminiStructured (el transporte REST antiguo) en esos casos. Las suites de ScriptedLlm no las ven porque el
  // doble no distingue «texto vacío» de «JSON inválido».
  {
    const NO_DATA = /Gemini no devolvió datos para analizar\. Revisa el archivo o las instrucciones\./;
    const reply = (parts: unknown[], finishReason?: string) => ({ candidates: [{ content: { role: 'model', parts }, ...(finishReason ? { finishReason } : {}) }] });
    const viaAdapter = (responses: unknown[]) => {
      let calls = 0;
      const client = clientFromTransport(async () => responses[Math.min(calls++, responses.length - 1)] as never);
      return { run: () => requestStructured({ client, invalidMessage: INVALID, request: { contents, schema } }), calls: () => calls };
    };
    const good = reply([{ text: '{"ok":true}' }], 'STOP');
    // STOP con texto vacío, o solo con razonamiento: «no devolvió datos», sin pagar un segundo intento.
    for (const [name, response] of [
      ['texto vacío', reply([{ text: '' }], 'STOP')],
      ['solo razonamiento', reply([{ text: 'pienso', thought: true }], 'STOP')],
      ['sin partes', reply([], 'STOP')],
      ['sin candidatos', {}],
    ] as const) {
      const probe = viaAdapter([response, good]);
      await assert.rejects(probe.run(), NO_DATA, name);
      assert.equal(probe.calls(), 1, `${name}: sin reintento pagado`);
    }
    // JSON válido sin finishReason: se acepta (el transporte REST no lo exigía).
    const noFinish = viaAdapter([reply([{ text: '{"ok":true}' }])]);
    assert.deepEqual((await noFinish.run()).data, { ok: true });
    assert.equal(noFinish.calls(), 1);
    // Texto que no es JSON y sin finishReason: JSON inválido, un reintento (no «UNKNOWN»).
    const noFinishBad = viaAdapter([reply([{ text: 'no-json' }]), good]);
    assert.deepEqual((await noFinishBad.run()).data, { ok: true });
    assert.equal(noFinishBad.calls(), 2);
    // Un motivo de fin conocido distinto de STOP sigue dando «no completó la respuesta (…)», aunque el texto esté vacío.
    const other = viaAdapter([reply([{ text: '' }], 'OTHER'), good]);
    await assert.rejects(other.run(), /no completó la respuesta \(OTHER\)/);
    assert.equal(other.calls(), 1);
    // Seguridad: ni se reintenta ni se dice «no devolvió datos»; el mensaje es el del puerto, en español.
    const safety = viaAdapter([reply([{ text: '' }], 'SAFETY'), good]);
    await assert.rejects(safety.run(), (error: unknown) => error instanceof LlmError && error.kind === 'blocked' && /filtros de seguridad/.test(error.message));
    assert.equal(safety.calls(), 1);
    const promptBlocked = viaAdapter([{ promptFeedback: { blockReason: 'SAFETY' } }, good]);
    await assert.rejects(promptBlocked.run(), (error: unknown) => error instanceof LlmError && error.kind === 'blocked');
    assert.equal(promptBlocked.calls(), 1);
  }
});

done();
