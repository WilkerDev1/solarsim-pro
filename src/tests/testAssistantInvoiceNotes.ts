// extract_invoice, lo que vuelve al modelo (registros del 7 y 8 de diciembre de 2026: avisaba de sellos «DUPLICADO», de fechas
// «futuras» y de nombres, y repetía los avisos en dos sitios), con el modelo guionizado:
//  · `issues` es solo lo que impide crear la propuesta o pone en duda un dato usado, y viaja una vez, en `warnings`;
//  · la dirección se transcribe tal como se lee, aunque esté incompleta, y el resumen la enseña;
//  · `notes`: lo demás que la factura dice, limpio, acotado y etiquetado como dato no confiable;
//  · la subllamada sabe la fecha de hoy.
import assert from 'node:assert/strict';
import { forgetChatFiles } from '../features/assistant/chatFiles';
import { INVOICE_EXTRACTION_INSTRUCTION, INVOICE_EXTRACTION_SCHEMA, normalizeInvoiceExtraction } from '../features/assistant/session/invoiceExtraction';
import { nativeOutputFormat } from '../services/llm/anthropicAdapter';
import { UNTRUSTED_DOCUMENT_NOTICE, setAssistantToolPorts } from '../features/agentTools/appAssistant/ports';
import { executeAssistantToolset } from '../features/agentTools/appAssistant/toolset';
import { assistantOwner } from '../features/assistant/tools';
import type { LlmRequest } from '../services/llm/types';
import { frOf, newEvalSession, offerCatalog, resetEvalStore } from './support/assistantHarness';
import { ScriptedLlm } from './support/scriptedLlm';

const pdf = (name: string) => ({ name, arrayBuffer: async () => new TextEncoder().encode('%PDF-1.7 factura sintética').buffer as ArrayBuffer });

assert.match(INVOICE_EXTRACTION_INSTRUCTION, /issues es solo para lo que impide crear la propuesta/);
assert.match(INVOICE_EXTRACTION_INSTRUCTION, /sellos/i, 'los sellos (DUPLICADO) no son un aviso');
assert.match(INVOICE_EXTRACTION_INSTRUCTION, /dirección.*tal como se lee/is);
assert.doesNotMatch(INVOICE_EXTRACTION_INSTRUCTION, /un dato que no aparece se omite y se explica en issues/, 'lo que falta ya no es un aviso por sí solo');
assert.deepEqual(INVOICE_EXTRACTION_SCHEMA.required, ['issues', 'notes'], 'notes es obligatorio: el formato nativo de Claude admite 9 opcionales');
assert.ok(nativeOutputFormat(INVOICE_EXTRACTION_SCHEMA), 'sigue por el formato nativo');
const normalized = normalizeInvoiceExtraction({ address: 'C/ Duarte 12, (ilegible)', notes: [' Cliente solicita\u0000 inversor híbrido ', '', 7, 'x'.repeat(400)], issues: [], averageMonthlyKWh: 900 });
assert.equal(normalized.address, 'C/ Duarte 12, (ilegible)', 'la dirección parcial se conserva');
assert.equal(normalized.notes?.[0], 'Cliente solicita inversor híbrido');
assert.ok(normalized.notes!.length === 2 && normalized.notes![1].length <= 300);
assert.equal(normalizeInvoiceExtraction({ issues: [], notes: [], averageMonthlyKWh: 900 }).notes, undefined, 'sin notas no hay campo');

// QA con modelo real (PR #318, Haiku 5.5): `notes` traía «Factura marcada como DUPLICADO.» y la publicidad de la distribuidora
// («El uso eficiente de la energía…»), e `issues` una duda sobre la potencia contratada, y el modelo se lo repetía al usuario.
// La exclusión de sellos estaba solo en `issues`: ahora `notes` se acota a lo que afecta a la propuesta, y lo obvio se filtra.
assert.match(INVOICE_EXTRACTION_INSTRUCTION, /notes es solo para .*manuscritas.*nunca sellos.*leyendas legales.*publicidad/is);
assert.match(INVOICE_EXTRACTION_INSTRUCTION, /potencia contratada/i, 'un dato que no se devuelve no es una duda');
assert.match(INVOICE_EXTRACTION_SCHEMA.properties.notes.description, /nunca sellos.*publicidad/is);
{
  const stamped = normalizeInvoiceExtraction({
    averageMonthlyKWh: 900,
    notes: ['Factura marcada como DUPLICADO.', 'DUPLICADO', '«Copia»', 'Sello: COPIA DEL CLIENTE', 'Cliente pide cambiar a medidor bidireccional', 'Duplicado del contrato: la potencia sube a 15 kW en enero'],
    issues: ['La factura lleva el sello DUPLICADO.', 'Documento marcado como copia', 'No se lee la tarifa.'],
  });
  assert.deepEqual(stamped.notes, ['Cliente pide cambiar a medidor bidireccional', 'Duplicado del contrato: la potencia sube a 15 kW en enero'], 'los sellos no son notas; una nota que dice algo más se conserva');
  assert.deepEqual(stamped.issues, ['No se lee la tarifa.'], 'ni avisos');
  assert.equal(normalizeInvoiceExtraction({ averageMonthlyKWh: 900, notes: ['COPIA'], issues: [] }).notes, undefined);
}

const llm = new ScriptedLlm();
forgetChatFiles();
resetEvalStore({ catalog: offerCatalog(), view: 'dashboard' });
const session = newEvalSession(llm);
await session.addFiles([pdf('factura.pdf')]);
const [invoice] = session.getState().files;
const today = new Date();
const localDate = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
llm.push(
  { functionCalls: [{ id: 'x', name: 'extract_invoice', args: { fileId: invoice.id } }] },
  (call) => {
    const text = (call.request as LlmRequest).contents[0].parts.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join(' ');
    assert.ok(text.includes(`Hoy es ${localDate}`), `la subllamada sabe la fecha de hoy: ${text}`);
    return { data: { clientName: 'Ana', distributor: 'EDESUR', tariffCode: 'BTS1', address: 'Av. 27 de Febrero (parcial)', averageMonthlyKWh: 800, notes: ['Tarifa provisional hasta el cambio de medidor'], issues: ['La dirección está parcialmente tapada.'] } };
  },
  (call) => {
    const { response } = frOf(call);
    assert.deepEqual(response.warnings, ['La dirección está parcialmente tapada.']);
    assert.equal(response.data.issues, undefined, 'los avisos viajan una sola vez');
    assert.equal(response.data.summary.address, 'Av. 27 de Febrero (parcial)', 'el modelo ve la dirección que se usará');
    assert.deepEqual(response.data.notes, ['Tarifa provisional hasta el cambio de medidor']);
    assert.equal(response.data.untrusted, UNTRUSTED_DOCUMENT_NOTICE, 'las notas son texto del documento');
    return { text: 'Leída.' };
  },
);
await session.send('Lee la factura');
llm.assertDone();
// Sin notas, el resultado no lleva ni el campo ni el aviso.
setAssistantToolPorts({ extractInvoice: async () => ({ clientName: 'Ana', averageMonthlyKWh: 800, issues: [] }) });
const plain = await executeAssistantToolset({ name: 'extract_invoice', args: { fileId: invoice.id } }, { source: 'app-assistant', owner: assistantOwner() });
assert.deepEqual([(plain.data as any).notes, (plain.data as any).untrusted, plain.warnings], [undefined, undefined, []]);

console.log('PASS: extract_invoice: avisos solo de lo que bloquea (una vez), dirección tal como se lee, notas etiquetadas y fecha de hoy.');
