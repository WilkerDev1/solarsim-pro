// Cotizaciones en la interfaz: adjuntos y destinos, editor, correo, emisor/exportación, navegación, vínculos con
// propuestas, hub, árbol lateral y módulo. Cada sección conserva íntegras las comprobaciones de su suite original.
import { isolateStore, section, suite } from './support/testKitB';
import './support/assetStub';
import './support/cssStub';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { PDFDocument, PDFName } from 'pdf-lib';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DEFAULT_FEATURE_SETTINGS, APPLICATION_FEATURES, featureKeysForClient, featureScope, featureSettingsForClient, isCompatibleFeatureSettings, isFeatureSettings, isFeatureSettingsForClient, managedFeatureKeys, normalizeFeatureSettings, quotationsFeatureEnabled } from '../../shared/applicationFeatures';
import { FEATURE_POLICY_V2_CLIENT_VERSION, FEATURE_POLICY_V3_CLIENT_VERSION, compareSemver } from '../../shared/clientVersion';
import { isOpenableExternalUrl } from '../../shared/externalUrl';
import { attachmentDestinationLabel, attachmentDestinationSummary, attachmentDestinations, emptyQuotationContent, toggledDestinations, validateQuotationContent, withAttachmentDestinations, type QuotationAttachment, type QuotationContent, freezePrintedDesign, templateFromQuotation, withoutLocalOnlyMissingIn, type QuotationSignature, QUOTATION_LIMITS, computeQuotationTotals, toCents, canTransitionQuotation, type QuotationStatus } from '../../shared/quotations';
import { ELECTSUN_LOGO_COLOR_BASE64 } from '../assets/electsunLogo';
import { PrimaryIconDock } from '../components/layout/PrimaryIconDock';
import { QuotationDetailDock } from '../components/quotations/hub/QuotationDetailDock';
import { QUOTATION_DRAG_MIME, hasQuotationDrag, readQuotationDrag, writeQuotationDrag } from '../components/quotations/hub/quotationDrag';
import { ApplicationFeaturesSection } from '../components/settings/sections/ApplicationFeaturesSection';
import { addAttachments, moveAttachment, removeAttachment, setDesign, setIssuer, updateAttachment, currencyChangeSummary, setDocumentFields } from '../domain/quotationEdit';
import { effectiveFeatureSettings } from '../features/application/featurePolicy';
import { enforceQuotationsFeature, isQuotationsView } from '../features/application/quotationsFeature';
import { ELECTSUN_BUILT_IN_BRAND } from '../features/brand/electsunBrand';
import { catalogDatasheetCandidates, formatFileSize, jpegOrientation, mergeQuotationAttachments, pdfFailure, pageCountLabel, prepareAttachmentFile, resolveAttachmentBytes, skippedAttachmentsMessage } from '../features/quotations/attachments';
import { quotationEditorActions } from '../features/quotations/editorActions';
import { quotationPdfFileName } from '../features/quotations/exportQuotationPdf';
import { companyForIssuer, issuerFromCompany, stampForIssuer } from '../features/quotations/issuer';
import { quotationSignatureFor, quotationStampFor } from '../features/quotations/library';
import { createAndOpenQuotation } from '../features/quotations/newQuotation';
import { estimateClosingHeight, estimateSignaturesHeight, paginateQuotation, SHEET_LAYOUT } from '../features/quotations/paginate';
import { requestFeaturePolicy } from '../services/featurePolicyService';
import { hydrateSimulationStore } from '../store/persistence/hydrateSimulationStore';
import { serializeSimulationStore } from '../store/persistence/serializeSimulationStore';
import type { SimulationStore } from '../store/types';
import { useSimulationStore as store, useSimulationStore } from '../store/useSimulationStore';
import type { ProjectSimulation, AttachedPDFDocument } from '../types';
import type { ClientRecord } from '../types/client';
import type { CompanyProfile } from '../types/companyProfile';
import type { SolarEquipmentItem } from '../types/equipment';
import type { ProjectFolder } from '../types/folder';
import type { QuotationRecord } from '../types/quotation';
import { emptyQuotationLibrary } from '../types/quotationLibrary';
import { bytesToDataUrl, dataUrlToBytes } from '../utils/dataUrl';
import { localIsoDate } from '../utils/localDate';

const done = suite('Quotations UI');
isolateStore(useSimulationStore);

// Destinos de los adjuntos de cotización: «Dentro del PDF» y «Archivo aparte en el correo», combinables y con al menos
// uno (docs/QUOTATION_EDITOR.md#adjuntos). Mapeo sobre `mode` + `alsoSeparate`, validación compartida, compatibilidad con
// la API 2.10.1 desplegada (descarta las claves desconocidas de cada adjunto), páginas de referencia de la vista previa
// (que nunca entran en el PDF exportado) y archivos del correo (docs/QUOTATIONS.md#compatibilidad-de-alsoseparate).
await section('QuotationAttachmentDestinations', async () => {
  registerHooks({ load: (url, context, next) => (url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context)) });
  const { setAttachmentDestinations, updateAttachment } = await import('../domain/quotationEdit');
  const { keepLocalOnlyFields, planQuotationPush, sameQuotationContent } = await import('../store/sync/quotationContent');
  const { quotationEmailAttachments } = await import('../features/quotations/quotationEmail');
  const { quotationPages } = await import('../features/quotations/exportQuotationPdf');
  const attachment = (id: string, extra: Partial<QuotationAttachment> = {}): QuotationAttachment => ({
    id, fileName: `${id}.pdf`, fileSize: 2048, pageCount: 3, title: `Título ${id}`, uploadedAt: '2026-11-27T00:00:00.000Z', mode: 'include', origin: 'manual', ...extra,
  });
  const pdfOnly = attachment('solo-pdf');
  const emailOnly = attachment('solo-correo', { mode: 'related', fileName: 'plano.png' });
  const both = attachment('ambos', { alsoSeparate: true, fileName: 'ficha.pdf' });
  // --- (1) Mapeo de los tres estados y la regla «al menos uno» -------------------------------------------------------
  {
    assert.deepEqual(attachmentDestinations(pdfOnly), { pdf: true, email: false }, 'solo PDF = include');
    assert.deepEqual(attachmentDestinations(emailOnly), { pdf: false, email: true }, 'solo correo = related');
    assert.deepEqual(attachmentDestinations(both), { pdf: true, email: true }, 'ambos = include + alsoSeparate');
    assert.deepEqual(attachmentDestinations({ mode: 'related', alsoSeparate: true }), { pdf: false, email: true }, 'alsoSeparate no significa nada con related');
    const toBoth = withAttachmentDestinations(pdfOnly, { pdf: true, email: true })!;
    assert.equal(toBoth.mode, 'include');
    assert.equal(toBoth.alsoSeparate, true);
    const toEmail = withAttachmentDestinations(both, { pdf: false, email: true })!;
    assert.equal(toEmail.mode, 'related');
    assert.ok(!('alsoSeparate' in toEmail), 'solo correo no arrastra alsoSeparate');
    const toPdf = withAttachmentDestinations(both, { pdf: true, email: false })!;
    assert.equal(toPdf.mode, 'include');
    assert.ok(!('alsoSeparate' in toPdf), 'solo PDF no lleva alsoSeparate');
    assert.equal(withAttachmentDestinations(pdfOnly, { pdf: false, email: false }), null, 'sin ningún destino: no se permite');
    assert.equal(pdfOnly.mode, 'include', 'nunca muta la entrada');
    assert.ok(!('alsoSeparate' in pdfOnly));
    // Conmutar: desmarcar el único destino deja ninguno (la pestaña lo impide); el otro se suma.
    assert.deepEqual(toggledDestinations(pdfOnly, 'pdf'), { pdf: false, email: false });
    assert.deepEqual(toggledDestinations(pdfOnly, 'email'), { pdf: true, email: true });
    assert.deepEqual(toggledDestinations(both, 'pdf'), { pdf: false, email: true });
    assert.deepEqual(toggledDestinations(emailOnly, 'email'), { pdf: false, email: false });
    // Edición pura: los tres estados, y sin destino no cambia nada (misma referencia).
    const content: QuotationContent = { ...emptyQuotationContent('2026-11-27'), attachments: [pdfOnly, emailOnly] };
    const edited = setAttachmentDestinations(content, 'solo-pdf', { pdf: true, email: true });
    assert.deepEqual(edited.attachments[0], { ...pdfOnly, alsoSeparate: true });
    assert.equal(setAttachmentDestinations(content, 'solo-pdf', { pdf: false, email: false }), content, 'al menos uno');
    assert.equal(setAttachmentDestinations(content, 'solo-pdf', { pdf: true, email: false }), content, 'sin cambios: misma referencia');
    assert.equal(setAttachmentDestinations(content, 'nadie', { pdf: true, email: true }), content);
    assert.equal(setAttachmentDestinations(edited, 'solo-pdf', { pdf: false, email: true }).attachments[0].mode, 'related');
    assert.ok(!('alsoSeparate' in updateAttachment(edited, 'solo-pdf', { mode: 'related' }).attachments[0]), 'pasar a related suelta alsoSeparate');
    // Resumen del encabezado de cada grupo y etiqueta corta del dock.
    assert.equal(attachmentDestinationSummary([pdfOnly, both, emailOnly]), '2 en el PDF · 2 aparte');
    assert.equal(attachmentDestinationSummary([pdfOnly, pdfOnly, emailOnly]), '2 en el PDF · 1 aparte');
    assert.equal(attachmentDestinationSummary([emailOnly]), '1 aparte');
    assert.equal(attachmentDestinationSummary([]), 'Ninguno');
    assert.deepEqual([pdfOnly, emailOnly, both].map(attachmentDestinationLabel), ['En el PDF', 'Aparte en el correo', 'En el PDF y aparte']);
  }
  // --- (2) Validación compartida: opcional, descartado con related, el contenido sin él sigue igual -------------------
  {
    const validate = (attachments: unknown[]) => validateQuotationContent({ ...emptyQuotationContent('2026-11-27'), attachments });
    const ok = (attachments: unknown[]) => { const r = validate(attachments); assert.ok(r.ok, r.ok ? '' : r.error); return r.ok ? r.value.attachments : []; };
    assert.equal(ok([both])[0].alsoSeparate, true, 'con include se guarda');
    assert.ok(!('alsoSeparate' in ok([{ ...emailOnly, alsoSeparate: true }])[0]), 'con related se descarta');
    assert.ok(!('alsoSeparate' in ok([{ ...pdfOnly, alsoSeparate: false }])[0]), 'false = ausente');
    assert.ok(!('alsoSeparate' in ok([{ ...pdfOnly, alsoSeparate: null }])[0]), 'null = ausente (no 400)');
    assert.deepEqual(ok([pdfOnly]), [pdfOnly], 'sin el campo, igual que antes');
    const garbage = validate([{ ...pdfOnly, alsoSeparate: 'sí' }]);
    assert.equal(garbage.ok, false, 'un valor que no es booleano se rechaza');
    const again = validateQuotationContent({ ...emptyQuotationContent('2026-11-27'), attachments: ok([both, emailOnly]) });
    assert.ok(again.ok && again.value.attachments[0].alsoSeparate === true, 'validar lo validado no lo cambia');
  }
  // API 2.10.1 desplegada: su validador (el `shared/` de origin/beta) rearma cada adjunto solo con las claves que conoce,
  // así que descarta `alsoSeparate` sin error. Se emula con esa misma lista blanca.
  const KNOWN_2_10_1 = ['id', 'fileName', 'fileSize', 'pageCount', 'title', 'uploadedAt', 'mode', 'origin', 'assetId', 'catalogItemId', 'sourceProjectId', 'thumbnailDataUrl'];
  const asOldApi = (content: QuotationContent): QuotationContent => ({
    ...content,
    attachments: content.attachments.map((a) => Object.fromEntries(Object.entries(a).filter(([key]) => KNOWN_2_10_1.includes(key))) as unknown as QuotationAttachment),
  });
  // --- (3) Compatibilidad pura: comparación, plan y copia del servidor ------------------------------------------------
  {
    const content = (attachments: QuotationAttachment[], extra: Partial<QuotationContent> = {}): QuotationContent => ({ ...emptyQuotationContent('2026-11-27'), attachments, ...extra });
    const local = content([both, emailOnly]);
    const server = asOldApi(local);
    assert.equal(server.attachments[0].alsoSeparate, undefined, 'la emulación descarta el campo');
    assert.equal(sameQuotationContent(server, local), true, 'la API anterior no lo guarda: no cuenta como diferencia');
    assert.equal(sameQuotationContent(local, server), false, 'el servidor lo tiene y la copia local no: diferencia');
    assert.equal(sameQuotationContent(content([{ ...both, mode: 'related', alsoSeparate: undefined }, emailOnly]), local), false, 'otro destino en el servidor sí cuenta');
    assert.equal(sameQuotationContent(content([pdfOnly, emailOnly]), local), false, 'otro adjunto sí cuenta');
    assert.equal(sameQuotationContent(server, local, { separate: false }), false, 'sin relajo (servidor sin moverse): es un cambio por publicar');
    // Planear desde la base: la base de una edición es el registro local confirmado, con lo conservado incluido.
    assert.deepEqual(planQuotationPush(local, local), [], 'lo conservado no se vuelve a publicar (sin bucle de PUT)');
    const fresh = planQuotationPush(server, local);
    assert.equal(fresh.length, 1, 'un destino recién marcado se publica aunque sea el único cambio');
    assert.equal(fresh[0].attachments[0].alsoSeparate, true);
    const plan = planQuotationPush(asOldApi(content([both, emailOnly], { notes: 'antes' })), local);
    assert.equal(plan.length, 1, 'cualquier otro cambio publica');
    assert.equal(plan[0].attachments[0].alsoSeparate, true, 'y el PUT lleva el campo para que la API nueva lo guarde');
    // Bloqueada con la base sin el campo: cambiar el estado no la reabre y el PUT no lleva lo que la base no tiene (una API
    // nueva lo tomaría por una edición de una bloqueada: 400 quotation_locked).
    const issued = content([both], {
      status: 'issued', client: { ...emptyQuotationContent('2026-11-27').client, name: 'C' },
      items: [{ id: 'l1', kind: 'item', description: 'x', quantity: 1, unit: 'UD', unitPriceCents: 100, discountPct: 0, taxable: false }],
    });
    const issuedBase = asOldApi(issued);
    const accepting = planQuotationPush(issuedBase, { ...issued, status: 'accepted' });
    assert.deepEqual(accepting.map((c) => c.status), ['accepted'], 'issued → accepted sin reabrir');
    assert.equal(accepting[0].attachments[0].alsoSeparate, undefined, 'el cambio de estado publica lo confirmado');
    assert.deepEqual(planQuotationPush(issuedBase, { ...issued, status: 'void' }).map((c) => c.status), ['void']);
    assert.deepEqual(planQuotationPush(issuedBase, issued), [], 'mismo estado y solo el campo: nada');
    // Con la base que sí lo trae (API nueva), salir de la bloqueada lo envía como lo tiene el servidor, sin reabrir.
    const fromServer = planQuotationPush(issued, { ...asOldApi(issued), status: 'accepted' });
    assert.deepEqual(fromServer.map((c) => c.status), ['accepted']);
    assert.equal(fromServer[0].attachments[0].alsoSeparate, true);
    // Con una edición real (otra nota), reabre primero con el contenido del servidor.
    assert.deepEqual(planQuotationPush(issued, { ...issued, notes: 'otra', status: 'accepted' }).map((c) => c.status), ['draft', 'issued', 'accepted']);
    const record = (c: QuotationContent): QuotationRecord => ({ ...c, id: 'q', number: 'COT-2026-0001', version: 1, baseVersion: 1, createdById: '', createdBy: '', createdAt: '', updatedAt: '' });
    assert.equal(keepLocalOnlyFields(record(server), record(local)).attachments[0].alsoSeparate, true, 'se conserva lo local');
    assert.equal(keepLocalOnlyFields(record(server), undefined).attachments[0].alsoSeparate, undefined);
    const serverRelated = content([{ ...pdfOnly, id: 'ambos', mode: 'related' }]);
    assert.equal(keepLocalOnlyFields(record(serverRelated), record(local)).attachments[0].alsoSeparate, undefined, 'otro destino en el servidor: manda el servidor');
    const unchanged = record(content([pdfOnly]));
    assert.equal(keepLocalOnlyFields(unchanged, record(content([pdfOnly]))), unchanged, 'nada que conservar: misma referencia');
  }
  // --- (4) Store real contra una API sintética (2.10.1 que descarta el campo, y una nueva que lo guarda) ---------------
  const { useSimulationStore: store } = await import('../store/useSimulationStore');
  const { installLockingApi } = await import('./quotationLockingApi');
  type LockingApiOptions = import('./quotationLockingApi').LockingApiOptions;
  const { forgetQuotationApiSupport } = await import('../store/sync/quotationContent');
  const { QuotationSyncService } = await import('../services/quotationSyncService');
  const { quotationEditorActions } = await import('../features/quotations/editorActions');
  const user = { id: 'owner', name: 'QA', email: 'qa@example.invalid', role: 'EDITOR' as const, organizationId: 'org' };
  const api = () => store.getState();
  const local = (id: string) => api().quotations.find((q) => q.id === id)!;
  const separateOf = (id: string, attachmentId: string) => local(id).attachments.find((a) => a.id === attachmentId)?.alsoSeparate;
  const validators = {
    old: (raw: unknown) => { const result = validateQuotationContent(raw); return result.ok ? { ...result, value: asOldApi(result.value) } : result; },
    new: (raw: unknown) => validateQuotationContent(raw),
  };
  async function setup(apiVersion: 'old' | 'new', serverUrl = `https://${apiVersion}-destinos.invalid`, options: LockingApiOptions = {}) {
    // Con el bloqueo de la API real: `quotation_locked` e `invalid_transition` (quotationLockingApi.ts).
    // La nueva declara en el GET los campos que guarda (`localOnlyFieldsStored`), salvo que la prueba diga otra cosa.
    const locking = installLockingApi(validators[apiVersion], { declares: apiVersion === 'new', ...options });
    const { rows, puts } = locking;
    api().setSyncSettings({ serverUrl, currentUser: user, authToken: 'synthetic', autoSyncEnabled: false, lastSyncTimestamp: null });
    store.setState({ quotations: [], quotationChanges: {}, quotationDeletionQueue: [], quotationSyncCursor: null, quotationSyncFeedback: null, projects: [] });
    // Referencias que el servidor ya conoce (como las de una propuesta): no hay bytes locales que subir.
    const ref = (c: string) => `asset:sha256:${c.repeat(64)}`;
    const created = api().createQuotationRecord({
      client: { name: 'Cliente', attention: '', taxId: '', phone: '', email: '', address: '' },
      items: [{ id: 'l1', kind: 'item', description: 'Sistema', quantity: 1, unit: 'UD', unitPriceCents: 100_00, discountPct: 0, taxable: false }],
      attachments: [attachment('a1', { assetId: ref('a') }), attachment('a2', { mode: 'related', assetId: ref('b') })],
    });
    assert.ok(created.ok);
    const id = created.ok ? created.quotation.id : '';
    const actions = quotationEditorActions(api, id);
    assert.equal((await api().syncQuotationsWithServer()).success, true);
    return { ...locking, rows, puts, id, actions };
  }
  const storedSeparate = (rows: Map<string, Record<string, unknown>>, id: string, attachmentId: string) =>
    (rows.get(id)!.attachments as QuotationAttachment[]).find((a) => a.id === attachmentId)?.alsoSeparate;
  async function scenario(apiVersion: 'old' | 'new') {
    const { rows, puts, id, actions, drop } = await setup(apiVersion);
    // «Ambos» y sincronizar: el valor local sobrevive, sin bucle de PUT.
    assert.equal(actions.edit((c) => setAttachmentDestinations(c, 'a1', { pdf: true, email: true })), null);
    assert.equal((await api().syncQuotationsWithServer()).success, true, `${apiVersion}: sync`);
    assert.equal(api().quotationChanges[id], undefined, `${apiVersion}: publicado sin conflicto`);
    assert.equal(storedSeparate(rows, id, 'a1'), apiVersion === 'new' ? true : undefined, `${apiVersion}: lo que guarda el servidor`);
    assert.equal(separateOf(id, 'a1'), true, `${apiVersion}: sobrevive a la sincronización`);
    let before = puts.length;
    assert.equal((await api().syncQuotationsWithServer()).success, true);
    assert.equal(puts.length, before, `${apiVersion}: sin bucle de PUT`);
    // Recibo perdido: la siguiente pasada lo recupera sin reenviar ni conflicto.
    assert.equal(actions.edit((c) => setAttachmentDestinations(c, 'a2', { pdf: true, email: true })), null);
    drop();
    assert.equal((await api().syncQuotationsWithServer()).success, false);
    const lost = puts.length;
    assert.equal((await api().syncQuotationsWithServer()).success, true, `${apiVersion}: recibo recuperado`);
    assert.equal(puts.length, lost, `${apiVersion}: sin reenviar`);
    assert.equal(api().quotationChanges[id], undefined, `${apiVersion}: sin conflicto ni cambio pendiente`);
    assert.deepEqual([separateOf(id, 'a1'), separateOf(id, 'a2'), local(id).attachments[1].mode], [true, true, 'include']);
    // Otra edición cualquiera publica el contenido entero, campo incluido.
    assert.equal(actions.edit((c) => ({ ...c, notes: 'Nota nueva' })), null);
    before = puts.length;
    await api().syncQuotationsWithServer();
    assert.equal(puts.length, before + 1);
    assert.equal(puts.at(-1)!.attachments[0].alsoSeparate, true, `${apiVersion}: el PUT lleva el campo`);
    assert.equal(separateOf(id, 'a1'), true);
    // Otro equipo pasa el adjunto a «solo correo» en el servidor: manda el servidor.
    rows.set(id, { ...rows.get(id)!, version: rows.get(id)!.version + 1, attachments: (rows.get(id)!.attachments as QuotationAttachment[]).map((a) => (a.id === 'a1' ? { ...a, mode: 'related', alsoSeparate: undefined } : a)) });
    store.setState({ quotationSyncCursor: null });
    await api().syncQuotationsWithServer();
    assert.equal(local(id).attachments[0].mode, 'related');
    assert.equal(separateOf(id, 'a1'), undefined, `${apiVersion}: con otro destino en el servidor no se arrastra lo local`);
  }
  /** Bloqueada con una base sin el campo (tras «Conservar la mía»): cambiar el estado no la reabre. */
  async function lockedScenario(apiVersion: 'old' | 'new', next: 'accepted' | 'void') {
    const { rows, puts, id, actions } = await setup(apiVersion);
    assert.equal(actions.edit((c) => setAttachmentDestinations(c, 'a1', { pdf: true, email: true })), null);
    assert.ok(api().setQuotationStatus(id, 'issued').ok);
    assert.equal((await api().syncQuotationsWithServer()).success, true);
    assert.equal(local(id).status, 'issued');
    assert.equal(separateOf(id, 'a1'), true);
    // La base confirmada no lo trae (p. ej. guardada por la API anterior antes de redesplegar): conflicto y «Conservar la mía».
    rows.set(id, { ...asOldApi(rows.get(id) as never), version: rows.get(id)!.version + 1, updatedAt: '2026-11-02T00:00:00.000Z' } as never);
    assert.ok(api().setQuotationStatus(id, next).ok);
    await api().syncQuotationsWithServer();
    assert.ok(api().quotationChanges[id]?.serverQuotation, `${apiVersion}: conflicto`);
    const before = puts.length;
    api().resolveQuotationConflict(id, 'keep_local');
    await api().syncQuotationsWithServer();
    assert.deepEqual(puts.slice(before).map((c) => c.status), [next], `${apiVersion}: issued → ${next} sin reabrir por el campo`);
    assert.equal(rows.get(id)!.status, next);
    assert.equal(api().quotationChanges[id], undefined);
    // Con la API anterior se conserva lo local; con la nueva (ya detectada: guarda el campo), un servidor sin él es su valor.
    assert.equal(separateOf(id, 'a1'), apiVersion === 'old' ? true : undefined, `${apiVersion}: destino tras «Conservar la mía»`);
  }
  /** «Usar la del servidor»: el valor local se descarta (queda el del servidor, o ninguno). */
  async function acceptServerScenario(apiVersion: 'old' | 'new') {
    const { rows, id, actions } = await setup(apiVersion);
    assert.equal(actions.edit((c) => setAttachmentDestinations(c, 'a1', { pdf: true, email: true })), null);
    assert.equal((await api().syncQuotationsWithServer()).success, true);
    rows.set(id, { ...asOldApi(rows.get(id) as never), version: rows.get(id)!.version + 1, notes: 'del otro equipo' } as never);
    assert.equal(actions.edit((c) => ({ ...c, notes: 'mía' })), null);
    await api().syncQuotationsWithServer();
    assert.ok(api().quotationChanges[id]?.serverQuotation, `${apiVersion}: conflicto`);
    api().resolveQuotationConflict(id, 'accept_server');
    assert.equal(local(id).notes, 'del otro equipo');
    assert.equal(separateOf(id, 'a1'), undefined, `${apiVersion}: «Usar la del servidor» descarta lo local`);
  }
  /** Escenario A: emitida con la API anterior (descarta el campo), aceptada después de redesplegar la API nueva. */
  async function redeployScenario() {
    const locking = await setup('old', 'https://redeploy-destinos.invalid');
    const { rows, responses, id, actions } = locking;
    assert.equal(actions.edit((c) => setAttachmentDestinations(c, 'a1', { pdf: true, email: true })), null);
    assert.ok(api().setQuotationStatus(id, 'issued').ok);
    assert.equal((await api().syncQuotationsWithServer()).success, true);
    assert.equal(storedSeparate(rows, id, 'a1'), undefined);
    assert.equal(separateOf(id, 'a1'), true);
    locking.setValidate(validators.new, true);
    const before = responses.length;
    assert.ok(api().setQuotationStatus(id, 'accepted').ok);
    assert.equal((await api().syncQuotationsWithServer()).success, true, 'A: aceptar tras redesplegar');
    assert.deepEqual(responses.slice(before), ['ok'], 'A: sin 400');
    assert.equal(api().quotationChanges[id], undefined);
    // Un «aparte» marcado contra la API anterior nunca llegó al servidor: al detectar la nueva, manda lo guardado (se
    // pierde; solo importa si se vuelve atrás la API).
    assert.equal(separateOf(id, 'a1'), undefined, 'A: la API nueva manda');
  }
  /** Escenario D: solo API nueva; un 2.10.x edita (borra el campo) y emite; este equipo la acepta. */
  async function oldClientScenario(restart: boolean, declares = true) {
    const { rows, responses, id, actions } = await setup('new', `https://d${restart ? '-restart' : ''}${declares ? '' : '-undeclared'}-destinos.invalid`, { declares });
    assert.equal(actions.edit((c) => setAttachmentDestinations(c, 'a1', { pdf: true, email: true })), null);
    assert.equal((await api().syncQuotationsWithServer()).success, true);
    assert.equal(storedSeparate(rows, id, 'a1'), true);
    rows.set(id, { ...asOldApi(rows.get(id) as never), status: 'issued', notes: 'emitida por 2.10.x', version: rows.get(id)!.version + 1 } as never);
    if (restart) forgetQuotationApiSupport();
    store.setState({ quotationSyncCursor: null });
    assert.equal((await api().syncQuotationsWithServer()).success, true);
    // La API que declara lo que guarda se reconoce también tras reiniciar; sin declaración ni memoria, se conserva lo local.
    const keepsLocal = restart && !declares;
    assert.equal(separateOf(id, 'a1'), keepsLocal ? true : undefined, keepsLocal ? 'D: sin declaración ni memoria se conserva lo local' : 'D: API que lo guarda: manda el servidor');
    const before = responses.length;
    assert.ok(api().setQuotationStatus(id, 'accepted').ok);
    assert.equal((await api().syncQuotationsWithServer()).success, true, 'D: aceptar no se atasca');
    assert.deepEqual(responses.slice(before), ['ok'], 'D: sin 400');
    assert.equal(rows.get(id)!.status, 'accepted');
    assert.equal(api().quotationChanges[id], undefined);
  }
  /**
   * Flota mixta con la API nueva: este equipo marca los dos destinos y emite; un 2.10.x (su validador descarta
   * `alsoSeparate`) acepta. La API lo trata como cambio de estado puro y conserva el campo; nadie queda en 400.
   */
  async function olderClientWritesScenario() {
    const { rows, responses, id, actions } = await setup('new', 'https://mixed-destinos.invalid');
    assert.equal(actions.edit((c) => setAttachmentDestinations(c, 'a1', { pdf: true, email: true })), null);
    assert.ok(api().setQuotationStatus(id, 'issued').ok);
    assert.equal((await api().syncQuotationsWithServer()).success, true);
    const row = rows.get(id)!;
    const transport = QuotationSyncService.transport('https://mixed-destinos.invalid', () => 'synthetic');
    const older = await QuotationSyncService.put(transport, id, { ...asOldApi(validateQuotationContent(row).ok ? (validateQuotationContent(row) as { value: QuotationContent }).value : (row as never)), status: 'accepted' }, row.version);
    assert.ok(older.ok, 'el cliente anterior acepta sin 400');
    assert.equal(older.ok && older.quotation.attachments[0].alsoSeparate, true, 'el recibo conserva el campo');
    assert.equal(storedSeparate(rows, id, 'a1'), true);
    // Otra diferencia real sigue bloqueada.
    const edited = await QuotationSyncService.put(transport, id, { ...asOldApi(validateQuotationContent(rows.get(id)!).ok ? (validateQuotationContent(rows.get(id)!) as { value: QuotationContent }).value : (row as never)), notes: 'otra', status: 'void' }, rows.get(id)!.version);
    assert.equal(!edited.ok && edited.code, 'quotation_locked');
    store.setState({ quotationSyncCursor: null });
    assert.equal((await api().syncQuotationsWithServer()).success, true);
    assert.equal(local(id).status, 'accepted');
    assert.equal(separateOf(id, 'a1'), true);
    void responses;
  }
  /** Escenario E: tras «Conservar la mía» con la base sin el campo, reabrir la emitida (→ borrador) no da 400. */
  async function reopenScenario(apiVersion: 'old' | 'new') {
    const { rows, responses, id, actions } = await setup(apiVersion, `https://e-${apiVersion}-destinos.invalid`);
    assert.equal(actions.edit((c) => setAttachmentDestinations(c, 'a1', { pdf: true, email: true })), null);
    assert.ok(api().setQuotationStatus(id, 'issued').ok);
    assert.equal((await api().syncQuotationsWithServer()).success, true);
    rows.set(id, { ...asOldApi(rows.get(id) as never), version: rows.get(id)!.version + 1 } as never);
    forgetQuotationApiSupport();
    assert.ok(api().setQuotationStatus(id, 'draft').ok);
    await api().syncQuotationsWithServer();
    assert.ok(api().quotationChanges[id]?.serverQuotation, `E ${apiVersion}: conflicto`);
    api().resolveQuotationConflict(id, 'keep_local');
    const before = responses.length;
    assert.equal((await api().syncQuotationsWithServer()).success, true, `E ${apiVersion}: reabrir`);
    assert.ok(responses.slice(before).length && responses.slice(before).every((r) => r === 'ok'), `E ${apiVersion}: sin 400 (${responses.slice(before)})`);
    assert.equal(rows.get(id)!.status, 'draft');
    assert.equal(api().quotationChanges[id], undefined);
    // Ya en borrador, la siguiente edición publica el destino local (la API nueva lo guarda).
    assert.equal(actions.edit((c) => ({ ...c, notes: 'reabierta' })), null);
    assert.equal((await api().syncQuotationsWithServer()).success, true);
    assert.equal(storedSeparate(rows, id, 'a1'), apiVersion === 'new' ? true : undefined);
    assert.equal(api().quotationChanges[id], undefined);
  }
  /** I1: con la API nueva detectada, desmarcar «aparte» en otro equipo se respeta aquí y no se revierte. */
  async function unmarkedElsewhereScenario() {
    const { rows, puts, id } = await setup('new', 'https://i1-destinos.invalid');
    const actions = quotationEditorActions(api, id);
    assert.equal(actions.edit((c) => setAttachmentDestinations(c, 'a1', { pdf: true, email: true })), null);
    assert.equal((await api().syncQuotationsWithServer()).success, true);
    const row = rows.get(id)!;
    rows.set(id, { ...row, version: row.version + 1, attachments: (row.attachments as QuotationAttachment[]).map((a) => (a.id === 'a1' ? { ...a, alsoSeparate: undefined } : a)) });
    store.setState({ quotationSyncCursor: null });
    const before = puts.length;
    assert.equal((await api().syncQuotationsWithServer()).success, true);
    assert.equal(separateOf(id, 'a1'), undefined, 'I1: se respeta lo desmarcado en otro equipo');
    assert.equal(actions.edit((c) => ({ ...c, notes: 'otra cosa' })), null);
    assert.equal((await api().syncQuotationsWithServer()).success, true);
    assert.equal(storedSeparate(rows, id, 'a1'), undefined, 'I1: no se revierte');
    assert.equal(puts.length, before + 1);
  }
  /** «Usar la del servidor» tras un rechazo: no vuelve a añadir lo local en la siguiente descarga, hasta una nueva edición. */
  async function rejectedAcceptServerScenario() {
    const { rows, rejectNext, id, actions } = await setup('old', 'https://reject-destinos.invalid');
    assert.equal(actions.edit((c) => setAttachmentDestinations(c, 'a1', { pdf: true, email: true })), null);
    assert.equal((await api().syncQuotationsWithServer()).success, true);
    assert.equal(separateOf(id, 'a1'), true);
    assert.equal(actions.edit((c) => ({ ...c, notes: 'rechazada' })), null);
    rejectNext('invalid');
    await api().syncQuotationsWithServer();
    assert.ok(api().quotationChanges[id]?.rejected, 'rechazo');
    api().resolveQuotationConflict(id, 'accept_server');
    assert.equal((await api().syncQuotationsWithServer()).success, true);
    assert.equal(separateOf(id, 'a1'), undefined, '«Usar la del servidor» no vuelve a añadir el campo');
    store.setState({ quotationSyncCursor: null });
    await api().syncQuotationsWithServer();
    assert.equal(separateOf(id, 'a1'), undefined, 'ni en la descarga siguiente');
    assert.equal(api().quotationChanges[id], undefined);
    // Una nueva edición del campo vuelve a conservarlo.
    assert.equal(actions.edit((c) => setAttachmentDestinations(c, 'a1', { pdf: true, email: true })), null);
    assert.equal((await api().syncQuotationsWithServer()).success, true);
    assert.equal(separateOf(id, 'a1'), true);
    void rows;
  }
  await redeployScenario();
  await oldClientScenario(false);
  await oldClientScenario(true);
  await oldClientScenario(true, false);
  await olderClientWritesScenario();
  await reopenScenario('old');
  await reopenScenario('new');
  await unmarkedElsewhereScenario();
  await rejectedAcceptServerScenario();
  await scenario('old');
  await scenario('new');
  for (const apiVersion of ['old', 'new'] as const) {
    await lockedScenario(apiVersion, 'accepted');
    await lockedScenario(apiVersion, 'void');
    await acceptServerScenario(apiVersion);
  }
  // --- (5) Correo: el PDF dice cuántos anexos lleva; aparte, los que van como archivo suelto ---------------------------
  {
    const files = quotationEmailAttachments('COT-2026-0147', [pdfOnly, emailOnly, both]);
    assert.deepEqual(files.map((f) => [f.id, f.name, f.separate]), [['quotation-pdf', 'COT-2026-0147.pdf', false], ['solo-correo', 'plano.png', true], ['ambos', 'ficha.pdf', true]]);
    assert.equal(files[0].note, 'Incluye 2 adjuntos');
    assert.match(files[2].note, /también va dentro del PDF/, 'el de ambos destinos lo dice');
    assert.doesNotMatch(files[1].note, /dentro del PDF/);
    assert.equal(quotationEmailAttachments(null, [pdfOnly])[0].note, 'Incluye 1 adjunto');
    assert.equal(quotationEmailAttachments(null, [pdfOnly]).length, 1, 'solo PDF: no va aparte');
    assert.equal(quotationEmailAttachments(null, [emailOnly])[0].note, 'La cotización', 'solo correo: el PDF no lo incluye');
    const { QuotationEmailPreview } = await import('../components/quotations/editor/QuotationEmailPreview');
    const html = (attachments: QuotationAttachment[]) => renderToStaticMarkup(React.createElement(QuotationEmailPreview, {
      quotation: { ...emptyQuotationContent('2026-11-27'), number: 'COT-2026-0147', signature: null, attachments }, draft: { overrides: {}, context: null }, onDraftChange: () => {},
    }));
    const mixed = html([pdfOnly, emailOnly, both]);
    assert.match(mixed, />incluye 2 adjuntos</, 'junto al PDF, cuántos adjuntos lleva dentro');
    assert.equal(mixed.match(/>[^<]*ncluye 2 adjuntos[^<]*</gi)?.length, 1, 'M1: no se repite para lectores de pantalla');
    assert.equal(mixed.match(/qe-mail-file-tag">Aparte</g)?.length, 2, 'aparte: solo correo y ambos');
    assert.ok(!mixed.includes('solo-pdf.pdf'), 'solo PDF no se lista aparte');
    assert.match(mixed, /Descarga el PDF \(ya lleva dentro sus adjuntos\) y adjúntalo junto con los archivos marcados «Aparte»/);
    const onlyPdf = html([pdfOnly]);
    assert.match(onlyPdf, />incluye 1 adjunto</);
    assert.doesNotMatch(onlyPdf, /Aparte/);
    assert.match(onlyPdf, /Descarga el PDF \(ya lleva dentro sus adjuntos\) y adjúntalo\./);
    const none = html([]);
    assert.doesNotMatch(none, /incluye/i);
    assert.match(none, /Descarga el PDF y adjúntalo\./);
  }
  // --- (6) Vista previa: páginas de referencia de los anexos, fuera de la exportación ---------------------------------
  {
    const { QuotationPreview, previewPageLabel, previewPageCountLabel } = await import('../components/quotations/editor/QuotationPreview');
    const sheet = { ...emptyQuotationContent('2026-11-27'), number: 'COT-2026-0147', signature: null, attachments: [pdfOnly, emailOnly, both] };
    // Vista previa continua: la hoja y, al final, las páginas de referencia, todas a la vez y en orden.
    const all = renderToStaticMarkup(React.createElement(QuotationPreview, { quotation: sheet, attachments: sheet.attachments }));
    const frames = [...all.matchAll(/class="qe-sheet-frame" role="group" aria-label="([^"]+)"/g)].map((m) => m[1]);
    assert.deepEqual(frames, ['Página 1 de 1', 'Anexo 1 de 2', 'Anexo 2 de 2'], 'cada hoja con su nombre, la hoja cuenta solo sus páginas y los anexos aparte');
    assert.match(all, /class="qe-page-count"[^>]*>1 página · 2 anexos</, 'la barra dice cuántas páginas hay, sin flechas');
    assert.ok(!all.includes('Página anterior') && !all.includes('Página siguiente'), 'sin paginador');
    assert.match(all, /data-quotation-page="1"/);
    assert.ok(all.indexOf('data-quotation-page="1"') < all.indexOf('data-quotation-annex-preview="1"') && all.indexOf('data-quotation-annex-preview="1"') < all.indexOf('data-quotation-annex-preview="2"'), 'anexos después de la hoja, en orden');
    assert.match(all, /2 adjuntos se ven al final como referencia/);
    const annexHtml = all.slice(all.indexOf('data-quotation-annex-preview="1"'));
    assert.doesNotMatch(annexHtml, /data-quotation-page=/, 'una página de referencia nunca lleva la marca de la hoja');
    for (const text of ['Vista previa', 'Se añadirá completo al exportar', 'Título solo-pdf', 'solo-pdf.pdf', '3 páginas']) assert.ok(annexHtml.includes(text), `anexo: ${text}`);
    assert.ok(all.includes('Título ambos') && all.includes('También va aparte en el correo'));
    assert.ok(!all.includes('Título solo-correo'), 'solo correo no tiene página de anexo');
    assert.deepEqual([previewPageCountLabel(1, 0), previewPageCountLabel(2, 0), previewPageCountLabel(3, 1)], ['1 página', '2 páginas', '3 páginas · 1 anexo']);
    // Miniatura de una ficha con `thumbnailDataUrl`; páginas por confirmar en una ficha del catálogo.
    const thumb = 'data:image/png;base64,iVBORw0KGgo=';
    const withThumb = renderToStaticMarkup(React.createElement(QuotationPreview, {
      quotation: sheet, attachments: [attachment('ficha', { origin: 'catalog', pageCount: 0, thumbnailDataUrl: thumb })],
    }));
    assert.ok(withThumb.includes(`src="${thumb}"`) && withThumb.includes('Páginas por confirmar'));
    assert.equal(previewPageLabel(0, 2, 3), 'Página 1 de 2');
    assert.equal(previewPageLabel(1, 2, 3), 'Página 2 de 2');
    assert.equal(previewPageLabel(2, 2, 3), 'Anexo 1 de 3');
    assert.equal(previewPageLabel(4, 2, 3), 'Anexo 3 de 3');
    // La exportación solo rasteriza la hoja: aunque un contenedor devolviera también páginas de referencia, se descartan.
    const element = (attrs: Record<string, string>) => ({ hasAttribute: (name: string) => name in attrs, attrs }) as unknown as HTMLElement;
    const sheetPage = element({ 'data-quotation-page': '1' });
    const fakeRoot = { querySelectorAll: () => [sheetPage, element({ 'data-quotation-page': '2', 'data-quotation-annex-preview': '1' }), element({ 'data-quotation-annex-preview': '2' })] } as unknown as ParentNode;
    assert.deepEqual(quotationPages(fakeRoot), [sheetPage]);
    // Y la raíz de exportación solo monta la hoja (nunca las páginas de referencia).
    const source = readFileSync(new URL('../components/quotations/editor/QuotationPreview.tsx', import.meta.url), 'utf8');
    const exportBlock = source.slice(source.indexOf('className="qe-export-root"'));
    assert.ok(exportBlock.includes('<QuotationSheet') && !exportBlock.includes('AnnexPreviewPage'), 'la raíz de exportación solo monta la hoja');
  }
  // --- (7) Pestaña «Adjuntos»: control de destinos en todos los grupos; bloqueada y LECTOR deshabilitado -------------
  {
    const { AttachmentsTab, LAST_DESTINATION_NOTICE } = await import('../components/quotations/editor/AttachmentsTab');
    const content: QuotationContent = {
      ...emptyQuotationContent('2026-11-27'), sourceProjectId: 'p-1',
      attachments: [pdfOnly, emailOnly, both, attachment('doc-propuesta', { mode: 'related', origin: 'proposal', sourceProjectId: 'p-1', assetId: `asset:sha256:${'c'.repeat(64)}` })],
    };
    const group = { name: 'Centro Médico', available: true, pending: 0, omitted: 0, refresh: () => ({ error: null, added: 0, overflow: 0 }), remove: () => null };
    const render = (readOnly: boolean) => renderToStaticMarkup(React.createElement(AttachmentsTab, { quotationId: 'q', content, readOnly, edit: () => null, catalog: [], online: true, sourceGroup: group }));
    const html = render(false);
    assert.equal(html.match(/role="group" aria-label="Destino del /g)?.length, 4, 'un control por adjunto, en todos los grupos');
    assert.ok(!html.includes('Solo relacionado') && !html.includes('Incluir en el PDF'), 'sin el par anterior');
    const groupOf = (name: string) => [...html.matchAll(new RegExp(`aria-label="Destino del ${name}">([^]*?)</div>`, 'g'))][0][1];
    const state = (name: string) => [...groupOf(name).matchAll(/<button[^>]*aria-pressed="(true|false)"[^>]*>([^]*?)<\/button>/g)].map((m) => `${m[2].replace(/<[^>]+>/g, '')}:${m[1]}`);
    assert.deepEqual(state('adjunto 1'), ['Dentro del PDF:true', 'Archivo aparte en el correo:false']);
    assert.deepEqual(state('adjunto 2'), ['Dentro del PDF:false', 'Archivo aparte en el correo:true']);
    assert.deepEqual(state('adjunto 3'), ['Dentro del PDF:true', 'Archivo aparte en el correo:true']);
    assert.deepEqual(state('documento de la propuesta 1'), ['Dentro del PDF:false', 'Archivo aparte en el correo:true']);
    assert.match(html, /2 en el PDF · 2 aparte/, 'resumen de «Otros documentos»');
    assert.match(html, />1 aparte</, 'resumen de «De la propuesta»');
    assert.match(html, /Se añade completo al final del PDF de la cotización/, 'qué hace «Dentro del PDF»');
    assert.match(html, /Va como archivo suelto junto al PDF/, 'qué hace «Archivo aparte en el correo»');
    assert.match(LAST_DESTINATION_NOTICE, /al menos un destino/);
    assert.doesNotMatch(html, /aria-pressed="(?:true|false)" disabled=""/, 'editable: nada desactivado');
    for (const locked of [render(true)]) {
      assert.equal(locked.match(/role="group" aria-label="Destino del /g)?.length, 4, 'bloqueada o LECTOR: se ve');
      assert.doesNotMatch(locked, /aria-pressed="(?:true|false)"(?! disabled="")/, 'todos los destinos deshabilitados');
    }
  }
});

// Adjuntos de la cotización: archivo subido (tipo real, tamaño, páginas), fichas del catálogo, bytes, fusión al PDF con
// tolerancia a adjuntos dañados o cifrados, firma y sello en la paginación, plantilla predeterminada y bloqueo.
await section('QuotationAttachments', async () => {
  const buffer = (bytes: Uint8Array): ArrayBuffer => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const PNG_BYTES = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
  const PNG = `data:image/png;base64,${PNG_BYTES.toString('base64')}`;
  const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
  const pdfWith = async (pages: number) => {
    const doc = await PDFDocument.create();
    for (let i = 0; i < pages; i++) doc.addPage([300, 400]);
    return buffer(await doc.save());
  };
  /** PDF con diccionario /Encrypt en el tráiler: pdf-lib lo reconoce como cifrado. */
  const encryptedPdf = async () => {
    const doc = await PDFDocument.create();
    doc.addPage([300, 400]);
    doc.context.trailerInfo.Encrypt = doc.context.register(doc.context.obj({ Filter: PDFName.of('Standard'), V: 1, R: 2 }));
    return buffer(await doc.save());
  };
  const now = '2026-11-26T12:00:00.000Z';
  const attachment = (id: string, extra: Partial<QuotationAttachment> = {}): QuotationAttachment => ({
    id, fileName: `${id}.pdf`, fileSize: 10, pageCount: 1, title: id, uploadedAt: now, mode: 'include', origin: 'manual', ...extra,
  });
  // ── Archivo subido ──
  const three = await pdfWith(3);
  const prepared = await prepareAttachmentFile({ name: 'Plano de la instalación.pdf', bytes: three }, { id: 'att-1', now });
  assert.ok(prepared.ok, prepared.ok ? '' : prepared.error);
  assert.equal(prepared.type, 'application/pdf');
  assert.equal(prepared.attachment.pageCount, 3);
  assert.equal(prepared.attachment.fileSize, three.byteLength);
  assert.equal(prepared.attachment.title, 'Plano de la instalación');
  assert.equal(prepared.attachment.mode, 'include');
  assert.equal(prepared.attachment.origin, 'manual');
  assert.equal(prepared.attachment.assetId, `asset:sha256:${sha(bytesToDataUrl(three, 'application/pdf'))}`, 'la referencia es la del servidor');
  assert.ok(validateQuotationContent(emptyQuotationContent('2026-11-26', { attachments: [prepared.attachment] })).ok, 'cabe en el contrato');
  const image = await prepareAttachmentFile({ name: 'foto.png', bytes: buffer(PNG_BYTES) }, { id: 'att-2', now });
  assert.ok(image.ok);
  assert.equal(image.attachment.pageCount, 1);
  // Tipo real: un SVG o un HTML con extensión .pdf/.png no entra; tampoco lo vacío, lo grande, lo cifrado o lo dañado.
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  for (const [name, bytes, pattern] of [
    ['logo.png', buffer(svg), /Formato no admitido/],
    ['ficha.pdf', buffer(Buffer.from('<!doctype html><p>no soy un pdf</p>')), /Formato no admitido/],
    ['vacio.pdf', new ArrayBuffer(0), /vacío/],
    ['grande.pdf', buffer(Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(8 * 1024 * 1024)])), /8 MB/],
    ['danado.pdf', buffer(Buffer.from('%PDF-1.4\nbasura sin objetos')), /dañado/],
  ] as const) {
    const result = await prepareAttachmentFile({ name, bytes }, { id: 'x', now });
    assert.equal(result.ok, false, name);
    if (!result.ok) assert.match(result.error, pattern, name);
  }
  const locked = await prepareAttachmentFile({ name: 'cifrado.pdf', bytes: await encryptedPdf() }, { id: 'x', now });
  assert.equal(locked.ok, false);
  if (!locked.ok) assert.match(locked.error, /contraseña o permisos/);
  const traversal = await prepareAttachmentFile({ name: '../../etc/passwd\u0000.pdf', bytes: three }, { id: 'x', now });
  assert.ok(traversal.ok);
  assert.ok(!traversal.attachment.fileName.includes('/'));
  assert.equal(formatFileSize(0), '');
  assert.equal(formatFileSize(2048), '2 KB');
  assert.equal(formatFileSize(3.4 * 1024 * 1024), '3.4 MB');
  assert.equal(pageCountLabel(0), 'Páginas por confirmar');
  assert.equal(pageCountLabel(1), '1 página');
  assert.equal(pageCountLabel(4), '4 páginas');
  // ── Fichas del catálogo: solo equipos de las líneas con PDF en el servidor, sin repetir ──
  const catalog = [
    { id: 'panel-1', displayName: 'Panel 620 W', datasheetAssetId: 'asset-panel', datasheetName: 'panel.pdf' },
    { id: 'inv-1', displayName: 'Inversor 10 kW', datasheetAssetId: 'asset-inv' },
    { id: 'bat-1', displayName: 'Batería', datasheetAssetId: 'asset-img', datasheetName: 'foto.png' },
    { id: 'cable', displayName: 'Cable' },
  ] as unknown as SolarEquipmentItem[];
  const lines = ['panel-1', 'panel-1', 'inv-1', 'bat-1', 'cable', undefined].map((catalogItemId, i) => ({
    id: `l${i}`, kind: 'item' as const, description: 'x', quantity: 1, unit: 'UD', unitPriceCents: 1, discountPct: 0, taxable: true, ...(catalogItemId ? { catalogItemId } : {}),
  }));
  const candidates = catalogDatasheetCandidates({ items: lines, attachments: [attachment('ya', { assetId: 'asset-inv', origin: 'catalog' })] }, catalog, now);
  assert.deepEqual(candidates.map((c) => [c.assetId, c.origin, c.catalogItemId, c.title, c.pageCount]), [['asset-panel', 'catalog', 'panel-1', 'Ficha técnica — Panel 620 W', 0]]);
  assert.ok(validateQuotationContent(emptyQuotationContent('2026-11-26', { attachments: candidates })).ok);
  assert.deepEqual(catalogDatasheetCandidates({ items: lines, attachments: [] }, [], now), [], 'sin catálogo, solo la subida manual');
  // ── Bytes: este equipo → servidor (y se guardan) → null ──
  const saved: string[] = [];
  const deps = {
    local: async (id: string) => (id === 'local' ? three : null),
    save: async (id: string) => { saved.push(id); },
    documentAssetBytes: async (ref: string) => (ref === 'asset:sha256:' + 'a'.repeat(64) ? buffer(dataUrlToBytes(bytesToDataUrl(PNG_BYTES, 'image/png'))!) : null),
    equipmentAsset: async (assetId: string) => (assetId === 'asset-panel' ? new Blob([three]) : assetId === 'asset-html' ? new Blob(['<html>']) : null),
  };
  assert.equal(await resolveAttachmentBytes(attachment('local'), deps), three);
  assert.equal((await resolveAttachmentBytes(attachment('srv', { assetId: 'asset:sha256:' + 'a'.repeat(64) }), deps))?.byteLength, PNG_BYTES.length);
  assert.equal((await resolveAttachmentBytes(attachment('cat', { assetId: 'asset-panel', origin: 'catalog' }), deps))?.byteLength, three.byteLength);
  assert.deepEqual(saved, ['srv', 'cat'], 'lo descargado queda en este equipo');
  assert.equal(await resolveAttachmentBytes(attachment('none'), deps), null);
  assert.equal(await resolveAttachmentBytes(attachment('html', { assetId: 'asset-html' }), deps), null, 'un activo que no es de la lista blanca no se usa');
  assert.equal(await resolveAttachmentBytes(attachment('boom', { assetId: 'asset-panel' }), { ...deps, local: async () => { throw new Error('IndexedDB'); } }), null, 'nunca lanza');
  // ── Fusión: PDF tal cual, imagen en A4, corrupto/cifrado/ausente se omiten sin romper ──
  const main = await pdfWith(2);
  const loaded: string[] = [];
  const item = (a: QuotationAttachment, bytes: ArrayBuffer | null) => ({ attachment: a, load: async () => { loaded.push(a.id); return bytes; } });
  const merged = await mergeQuotationAttachments(main, [
    item(attachment('pdf3'), three),
    item(attachment('foto', { title: 'Foto del techo' }), buffer(PNG_BYTES)),
    item(attachment('solo-enlazado', { mode: 'related' }), three),
    item(attachment('roto', { title: 'Ficha rota' }), buffer(Buffer.from('%PDF-1.4\nbasura'))),
    item(attachment('cifrado', { title: 'Contrato' }), await encryptedPdf()),
    item(attachment('ausente', { title: 'Plano' }), null),
    item(attachment('webp', { title: 'Render' }), buffer(Buffer.from('RIFF\0\0\0\0WEBPVP8 '))),
    item(attachment('svg', { title: 'Logo' }), buffer(svg)),
  ]);
  const result = await PDFDocument.load(merged.bytes);
  assert.equal(result.getPageCount(), 2 + 3 + 1, 'cotización + PDF de 3 páginas + 1 página de imagen; «related» no entra');
  const imagePage = result.getPage(5);
  assert.deepEqual([Math.round(imagePage.getWidth()), Math.round(imagePage.getHeight())], [595, 842], 'la imagen va en una página A4');
  assert.equal(merged.merged, 2);
  assert.ok(!loaded.includes('solo-enlazado'), 'un adjunto relacionado ni se carga');
  assert.deepEqual(merged.skipped.map((s) => [s.id, s.reason]), [
    ['roto', 'está dañado'],
    ['cifrado', 'está protegido con contraseña o permisos'],
    ['ausente', 'no está disponible en este equipo ni en el servidor'],
    ['webp', 'formato de imagen que no se puede incluir'],
    ['svg', 'formato no admitido'],
  ]);
  assert.match(skippedAttachmentsMessage(merged.skipped)!, /sin 5 adjuntos: «Ficha rota» \(está dañado\)/);
  assert.equal(skippedAttachmentsMessage([]), null);
  // Los dos destinos (`include` + `alsoSeparate`) se fusionan igual que «Dentro del PDF» solo; «aparte» no cambia la fusión.
  {
    const both = await mergeQuotationAttachments(main, [
      item(attachment('ambos', { alsoSeparate: true }), three),
      item(attachment('aparte', { mode: 'related' }), three),
    ]);
    assert.equal(both.merged, 1);
    assert.equal((await PDFDocument.load(both.bytes)).getPageCount(), 2 + 3, 'el de los dos destinos entra entero; el que solo va aparte, no');
  }
  const withConverter = await mergeQuotationAttachments(main, [item(attachment('webp'), buffer(Buffer.from('RIFF\0\0\0\0WEBPVP8 ')))], { toEmbeddable: async () => buffer(PNG_BYTES) });
  assert.equal(withConverter.merged, 1, 'WebP convertido a PNG se incluye');
  assert.equal((await mergeQuotationAttachments(main, [])).skipped.length, 0);
  // Tope total de memoria: lo que no cabe se omite sin cargarlo (si conoce su tamaño) y se avisa.
  loaded.length = 0;
  const capped = await mergeQuotationAttachments(main, [
    item(attachment('a', { fileSize: three.byteLength }), three),
    item(attachment('b', { fileSize: three.byteLength }), three),
    item(attachment('c', { fileSize: 0 }), three),
  ], { maxTotalBytes: three.byteLength + 10 });
  assert.equal(capped.merged, 1);
  assert.deepEqual(capped.skipped.map((s) => s.id), ['b', 'c']);
  assert.deepEqual(loaded, ['a', 'c'], 'el que ya se sabe que no cabe no se carga');
  // Motivos distintos: protegido, formato no soportado y dañado.
  assert.equal(pdfFailure(Object.assign(new Error('Input document to `PDFDocument.load` is encrypted'), { name: 'EncryptedPDFError' })), 'protected');
  assert.equal(pdfFailure(new Error('Object streams with compression filter X are not supported')), 'unsupported');
  assert.equal(pdfFailure(new Error('Failed to parse PDF document')), 'damaged');
  // Orientación EXIF de un JPEG (APP1 «Exif» con la etiqueta 0x0112).
  const exif = (orientation: number, little = false) => {
    const u16 = (v: number) => (little ? [v & 0xff, v >> 8] : [v >> 8, v & 0xff]);
    const u32 = (v: number) => (little ? [v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, v >>> 24] : [v >>> 24, (v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff]);
    const tiff = [...(little ? [0x49, 0x49] : [0x4d, 0x4d]), ...u16(42), ...u32(8), ...u16(1), ...u16(0x0112), ...u16(3), ...u32(1), ...u16(orientation), 0, 0, ...u32(0)];
    const app1 = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff];
    return buffer(Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, ...u16b(app1.length + 2), ...app1, 0xff, 0xd9]));
  };
  const u16b = (v: number) => [v >> 8, v & 0xff];
  assert.equal(jpegOrientation(exif(6)), 6);
  assert.equal(jpegOrientation(exif(8, true)), 8);
  assert.equal(jpegOrientation(exif(3)), 3);
  assert.equal(jpegOrientation(buffer(Uint8Array.from([0xff, 0xd8, 0xff, 0xdb, 0, 4, 0, 0]))), 1, 'sin EXIF');
  assert.equal(jpegOrientation(buffer(PNG_BYTES)), 1, 'no es JPEG');
  assert.equal(jpegOrientation(buffer(Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, 0, 200]))), 1, 'EXIF truncado no lanza');
  // ── Edición pura de adjuntos y diseño ──
  let content = emptyQuotationContent('2026-11-26');
  content = addAttachments(content, [attachment('a'), attachment('b'), attachment('a')]);
  assert.deepEqual(content.attachments.map((a) => a.id), ['a', 'b']);
  assert.equal(addAttachments(content, [attachment('a')]), content, 'sin cambios, misma referencia');
  content = moveAttachment(content, 'b', -1);
  assert.deepEqual(content.attachments.map((a) => a.id), ['b', 'a']);
  assert.equal(moveAttachment(content, 'b', -1), content);
  content = updateAttachment(content, 'a', { title: 'Plano', mode: 'related' });
  assert.deepEqual([content.attachments[1].title, content.attachments[1].mode], ['Plano', 'related']);
  assert.equal(updateAttachment(content, 'a', { title: 'Plano' }), content);
  content = removeAttachment(content, 'b');
  assert.deepEqual(content.attachments.map((a) => a.id), ['a']);
  const designed = setDesign({ ...content, design: { ...content.design, templateId: 't', signatureId: 's' } }, { accent: '#1f3fb4', signatureId: undefined });
  assert.equal(designed.design.accent, '#1f3fb4');
  assert.equal(designed.design.templateId, 't');
  assert.ok(!('signatureId' in designed.design));
  // ── Firma y sello que imprime la hoja ──
  const sig = (id: string, kind: 'signature' | 'stamp', isDefault: boolean, extra: Partial<QuotationSignature> = {}): QuotationSignature => ({
    id, kind, name: id, role: '', image: PNG, isDefault, version: 0, baseVersion: 0, createdById: '', createdBy: '', createdAt: now, updatedAt: now, ...extra,
  });
  const library = [sig('s-def', 'signature', true), sig('s-other', 'signature', false), sig('stamp-def', 'stamp', true, { image: 'data:image/png;base64,c3RhbXA=' })];
  const design = emptyQuotationContent('2026-11-26').design;
  assert.equal(quotationSignatureFor(design, library)?.id, 's-def', 'sin elección, la predeterminada');
  assert.equal(quotationSignatureFor({ ...design, signatureId: 's-other' }, library)?.id, 's-other');
  assert.equal(quotationSignatureFor({ ...design, signatureId: 'stamp-def' }, library)?.id, 's-def', 'un sello no sirve de firma');
  assert.equal(quotationSignatureFor({ ...design, showSignature: false }, library), null);
  assert.equal(quotationStampFor(design, library, 'seal-membrete'), 'data:image/png;base64,c3RhbXA=', 'el sello predeterminado de la organización');
  assert.equal(quotationStampFor(design, [], 'seal-membrete'), 'seal-membrete', 'sin sello propio, el del membrete');
  assert.equal(quotationStampFor({ ...design, showStamp: false }, library, 'seal-membrete'), null);
  // Sello propio (`stampId`, cotización importada con otro emisor): el suyo; si se borró, nunca el predeterminado.
  const pinned = { ...design, stampId: 'stamp-own' };
  const withOwn = [...library, sig('stamp-own', 'stamp', false, { image: 'data:image/png;base64,cHJvcGlv' })];
  assert.equal(quotationStampFor(pinned, withOwn, 'seal-membrete'), 'data:image/png;base64,cHJvcGlv');
  assert.equal(quotationStampFor(pinned, library, 'seal-membrete'), 'seal-membrete');
  assert.equal(quotationStampFor({ ...design, stampId: 's-def' }, library, null), null, 'una firma no sirve de sello');
  assert.equal(freezePrintedDesign(pinned, withOwn).stampImage, 'data:image/png;base64,cHJvcGlv');
  assert.equal(freezePrintedDesign(pinned, withOwn).stampId, 'stamp-own', 'reabrirla sigue con el suyo');
  assert.equal(freezePrintedDesign(pinned, library).stampImage, undefined);
  const own = emptyQuotationContent('2026-11-26', { design: pinned });
  assert.equal(setIssuer(own, own.issuer).design.stampId, undefined, 'otro emisor no hereda el sello');
  assert.equal(setDesign(own, { showStamp: true, stampId: undefined }).design.stampId, undefined);
  assert.equal((templateFromQuotation(own, 'P').design as { stampId?: string }).stampId, undefined, 'una plantilla no lo lleva');
  const validOwn = validateQuotationContent(own);
  assert.ok(validOwn.ok && validOwn.value.design.stampId === 'stamp-own');
  // Un cliente 2.18 que cambia el estado de una bloqueada deja fuera el campo: no cuenta como edición.
  assert.deepEqual(withoutLocalOnlyMissingIn(own, { ...own, design }).design, design);
  assert.equal(withoutLocalOnlyMissingIn(own, own), own);
  // ── Paginación: la firma con nombre y cargo largos cuenta su altura y el cierre nunca invade el pie ──
  const base = estimateSignaturesHeight('Ana');
  const L = SHEET_LAYOUT;
  const above = Math.max(L.signaturesArea, L.signaturesStampAbove);
  assert.equal(base, above + L.signaturesRule + L.rowLine + L.signaturesRoleLine + L.signaturesBottom, 'sin firma: espacio o sello encima de la raya, nombre y «Cotizado por»');
  // El sello cruza la raya hacia abajo solo lo que ocupan nombre y cargo (nunca baja hasta el relleno inferior) y el
  // nombre y el cargo caben a su izquierda en la columna del emisor.
  assert.ok(L.signaturesStamp - L.signaturesStampAbove <= L.signaturesRule + L.rowLine + L.signaturesRoleLine, 'el sello no baja más que nombre y cargo');
  const column = (L.contentWidth - 64) / 2;
  assert.ok(L.signaturesNameEm * 13 <= column - L.signaturesStamp - 8 && L.signaturesRoleEm * 11 <= column - L.signaturesStamp - 8, 'nombre y cargo no llegan al sello');
  assert.equal(estimateSignaturesHeight('Ana', { name: 'Idali Candelario', role: 'Ventas' }), base, 'un cargo corto cabe en su renglón');
  const longSigner = { name: 'Idali Candelario de los Santos Rodríguez Martínez', role: 'Gerente comercial y de proyectos fotovoltaicos de la región norte' };
  const tall = estimateSignaturesHeight('Ana', longSigner);
  assert.ok(tall > base, `nombre y cargo largos crecen (${tall} > ${base})`);
  assert.equal(tall, above + L.signaturesRule + 2 * L.signaturesRoleLine + 2 * L.rowLine + L.signaturesBottom, 'acotado a dos renglones cada uno');
  const doc = emptyQuotationContent('2026-11-26', {
    client: { name: 'Hotel', attention: '', taxId: '', phone: '', email: '', address: '' },
    items: Array.from({ length: 14 }, (_, i) => ({ id: `l${i}`, kind: 'item' as const, description: `Línea ${i} con una descripción de equipo`, quantity: 1, unit: 'UD', unitPriceCents: 100_00, discountPct: 0, taxable: true })),
  });
  const withSignature = { ...doc, signature: longSigner };
  assert.ok(estimateClosingHeight(withSignature, true) > estimateClosingHeight(doc, true));
  for (const input of [doc, withSignature]) for (const page of paginateQuotation(input)) assert.ok(page.estimatedHeight <= page.capacity, `${page.estimatedHeight} ≤ ${page.capacity}`);
  // Con una cantidad de líneas en el límite, la firma alta empuja el cierre a otra página en vez de cortar el pie.
  let pushed = false;
  for (let count = 1; count <= 25 && !pushed; count++) {
    for (let notes = 0; notes <= 6 && !pushed; notes++) {
      const sized = { ...doc, notes: Array.from({ length: notes }, (_, i) => `Nota ${i}`).join('\n'), items: Array.from({ length: count }, (_, i) => ({ ...doc.items[0], id: `x${i}` })) };
      const longer = paginateQuotation({ ...sized, signature: longSigner });
      pushed = paginateQuotation(sized).length < longer.length;
      if (pushed) for (const page of longer) assert.ok(page.estimatedHeight <= page.capacity);
    }
  }
  assert.ok(pushed, 'en algún tamaño la firma alta añade una página');
  // ── Plantilla predeterminada en las cotizaciones nuevas, y una cotización bloqueada no se modifica ──
  store.setState({ quotations: [], quotationChanges: {}, quotationLibrary: emptyQuotationLibrary(), companies: [], activeCompanyId: 'none' });
  store.getState().setSyncSettings({ ...store.getState().syncSettings, currentUser: null, authToken: null, autoSyncEnabled: false });
  const plain = createAndOpenQuotation();
  assert.ok(plain.ok);
  assert.equal(store.getState().quotations.find((q) => q.id === (plain as { id: string }).id)!.design.layout, 'clasica', 'sin plantilla, el diseño de fábrica');
  const tpl = store.getState().createQuotationTemplate({
    name: 'Banda azul', design: { layout: 'banda', accent: '#1f3fb4', typography: 'serif', showSignature: false, showStamp: true },
    notes: 'Precios sujetos a disponibilidad.', paymentTerms: '60% de avance', validityDays: 10, isDefault: true,
  });
  assert.ok(tpl.ok);
  const fromTemplate = createAndOpenQuotation();
  assert.ok(fromTemplate.ok);
  const q = store.getState().quotations.find((x) => x.id === (fromTemplate as { id: string }).id)!;
  assert.deepEqual(q.design, { layout: 'banda', accent: '#1f3fb4', typography: 'serif', showSignature: false, showStamp: true, templateId: tpl.ok ? tpl.record.id : '' });
  assert.equal(q.notes, 'Precios sujetos a disponibilidad.');
  assert.equal(q.paymentTerms, '60% de avance');
  const [y, m, d] = q.issueDate.split('-').map(Number);
  assert.equal(q.validUntil, new Date(Date.UTC(y, m - 1, d + 10)).toISOString().slice(0, 10));
  const explicit = createAndOpenQuotation({ design: { layout: 'minimal', accent: '#182230', typography: 'sans', showSignature: true, showStamp: false } });
  assert.ok(explicit.ok);
  assert.equal(store.getState().quotations.find((x) => x.id === (explicit as { id: string }).id)!.design.layout, 'minimal', 'un diseño explícito gana');
  // Bloqueada (emitida): los adjuntos y el diseño no cambian.
  const issued = store.getState().createQuotationRecord({ client: { name: 'Hotel', attention: '', taxId: '', phone: '', email: '', address: '' }, items: doc.items.slice(0, 1) });
  assert.ok(issued.ok);
  const id = issued.ok ? issued.quotation.id : '';
  assert.ok(store.getState().setQuotationStatus(id, 'issued').ok);
  const actions = quotationEditorActions(store.getState, id);
  assert.match(actions.edit((c) => addAttachments(c, [attachment('nuevo')]))!, /no es un borrador/);
  assert.match(actions.edit((c) => setDesign(c, { accent: '#b4541f' }))!, /no es un borrador/);
  assert.deepEqual(store.getState().quotations.find((x) => x.id === id)!.attachments, []);
  // En borrador sí.
  assert.ok(store.getState().setQuotationStatus(id, 'draft').ok);
  assert.equal(actions.edit((c) => addAttachments(c, [attachment('nuevo')])), null);
  assert.equal(store.getState().quotations.find((x) => x.id === id)!.attachments.length, 1);
  // ── B1: una cotización emitida conserva la firma y el sello con que se emitió ──
  {
    const { printedSignature, printedStamp } = await import('../features/quotations/library');
    const { PDFAttachmentStorage } = await import('../services/pdfAttachmentStorage');
    const api = () => store.getState();
    const setSignatures = (items: QuotationSignature[]) =>
      store.setState((s) => ({ quotationLibrary: { ...s.quotationLibrary, signatures: { ...s.quotationLibrary.signatures, items } } }));
    setSignatures([sig('s-idali', 'signature', true, { name: 'Idali', role: 'Ventas' }), sig('stamp-org', 'stamp', true, { image: 'data:image/png;base64,c3RhbXA=' })]);
    const draft = api().createQuotationRecord({ client: { name: 'Hotel', attention: '', taxId: '', phone: '', email: '', address: '' }, items: doc.items.slice(0, 1) });
    assert.ok(draft.ok);
    const qid = draft.ok ? draft.quotation.id : '';
    const get = () => api().quotations.find((x) => x.id === qid)!;
    const signatures = () => api().quotationLibrary.signatures.items;
    // El borrador sigue la selección de la biblioteca.
    assert.equal(printedSignature(get(), signatures())?.name, 'Idali');
    setSignatures([...signatures(), sig('s-mayler', 'signature', false, { name: 'Mayler', role: 'Gerente' })]);
    assert.ok(api().updateQuotationRecord(qid, { design: { ...get().design, signatureId: 's-mayler' } }).ok);
    assert.equal(printedSignature(get(), signatures())?.name, 'Mayler', 'el borrador cambia al elegir otra firma');
    assert.equal(get().design.signature, undefined, 'en borrador no hay copia fija');
    // Emitir fija la copia.
    assert.ok(api().setQuotationStatus(qid, 'issued').ok);
    assert.deepEqual(get().design.signature, { name: 'Mayler', role: 'Gerente', image: PNG });
    assert.equal(get().design.stampImage, 'data:image/png;base64,c3RhbXA=');
    // Borrar la firma, cambiar la predeterminada o el sello no cambia lo que imprime la emitida.
    setSignatures([sig('s-nueva', 'signature', true, { name: 'Otra persona' }), sig('stamp-nuevo', 'stamp', true, { image: 'data:image/png;base64,bnVldm8=' })]);
    assert.deepEqual(printedSignature(get(), signatures()), { name: 'Mayler', role: 'Gerente', image: PNG });
    assert.equal(printedStamp(get(), signatures(), 'seal-membrete'), 'data:image/png;base64,c3RhbXA=');
    // Emitidas antes de las firmas (sin copia): ninguna firma aunque alguien importe la primera; el sello del membrete.
    const legacy = { status: 'issued' as const, design: { layout: 'clasica' as const, accent: '#087b58', typography: 'sans' as const, showSignature: true, showStamp: true } };
    assert.equal(printedSignature(legacy, signatures()), null, 'importar la primera firma no altera una emitida');
    assert.equal(printedStamp(legacy, signatures(), 'seal-membrete'), 'seal-membrete', 'conserva el sello del membrete');
    assert.equal(printedStamp(legacy, [], null), null);
    // Reabrir vuelve a seguir la biblioteca; volver a emitir fija la selección de ese momento.
    assert.ok(api().setQuotationStatus(qid, 'draft').ok);
    assert.equal(printedSignature(get(), signatures())?.name, 'Otra persona', 'la elegida ya no existe: la predeterminada');
    assert.ok(api().setQuotationStatus(qid, 'issued').ok);
    assert.equal(get().design.signature?.name, 'Otra persona');
    // Sin firma ni sello visibles, la copia no se guarda.
    assert.ok(api().setQuotationStatus(qid, 'draft').ok);
    assert.ok(api().updateQuotationRecord(qid, { design: { ...get().design, showSignature: false, showStamp: false } }).ok);
    assert.ok(api().setQuotationStatus(qid, 'issued').ok);
    assert.equal(get().design.signature, undefined);
    assert.equal(get().design.stampImage, undefined);
    // Compatibilidad: contenido sin copias sigue siendo válido y una copia mal formada se rechaza.
    assert.ok(validateQuotationContent({ ...emptyQuotationContent('2026-11-26'), design: legacy.design }).ok);
    assert.equal(validateQuotationContent({ ...emptyQuotationContent('2026-11-26'), design: { ...legacy.design, stampImage: 'data:image/svg+xml;base64,PHN2Zz4=' } }).ok, false);
    assert.equal(validateQuotationContent({ ...emptyQuotationContent('2026-11-26'), design: { ...legacy.design, signature: 'Idali' } }).ok, false);
    // ── I4: duplicar da ids nuevos a los adjuntos propios y copia sus bytes ──
    assert.ok(api().setQuotationStatus(qid, 'draft').ok);
    const bytes = await pdfWith(1);
    await PDFAttachmentStorage.saveAttachment('att-own', qid, 'plano.pdf', bytes);
    assert.ok(api().updateQuotationRecord(qid, { attachments: [attachment('att-own'), attachment('att-catalog-x', { origin: 'catalog', assetId: 'asset-x' })] }).ok);
    const copy = api().duplicateQuotationRecord(qid);
    assert.ok(copy.ok);
    const copied = copy.ok ? copy.quotation.attachments : [];
    assert.notEqual(copied[0].id, 'att-own', 'el adjunto propio recibe un id nuevo');
    assert.equal(copied[1].id, 'att-catalog-x', 'la ficha del catálogo conserva el suyo');
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(await PDFAttachmentStorage.getAttachment(copied[0].id), bytes, 'la copia tiene sus propios bytes');
    const { attachmentBytesUnused } = await import('../features/quotations/attachments');
    assert.equal(attachmentBytesUnused(api().quotations, attachment('att-own')), false, 'el original aún lo usa');
    assert.equal(attachmentBytesUnused([], attachment('att-own')), true);
    assert.equal(attachmentBytesUnused([], attachment('att-catalog-x', { origin: 'catalog' })), false, 'las fichas del catálogo nunca se borran');
  }
  // ── I1/I2/M9: publicar adjuntos e imágenes ──
  {
    const { publishQuotationAssets, createUploadedAttachments } = await import('../store/sync/quotationAssets');
    const memory = new Map<string, string>();
    const uploads = createUploadedAttachments({ getItem: (k) => memory.get(k) ?? null, setItem: (k, v) => { memory.set(k, v); } });
    const pdf = await pdfWith(2);
    const prepared = await prepareAttachmentFile({ name: 'plano.pdf', bytes: pdf }, { id: 'att-pub', now });
    assert.ok(prepared.ok);
    const withAttachment = emptyQuotationContent('2026-11-26', { attachments: [prepared.attachment, attachment('equipo', { origin: 'catalog', assetId: 'uuid-equipo' })] });
    let reads = 0, posted = 0, failing = true;
    const deps = {
      scope: 'srv|org', uploads,
      upload: async () => { if (failing) throw new Error('sin red'); posted++; return 'ok'; },
      attachmentBytes: async () => { reads++; return pdf; },
    };
    assert.deepEqual((await publishQuotationAssets(withAttachment, deps)).pending, ['«plano»'], 'subida fallida: pendiente, no se publica');
    failing = false;
    assert.deepEqual((await publishQuotationAssets(withAttachment, deps)).pending, []);
    assert.equal(posted, 1, 'la ficha de equipment_assets no se sube');
    const readsBefore = reads;
    assert.deepEqual((await publishQuotationAssets(withAttachment, deps)).pending, []);
    assert.equal(reads, readsBefore, 'ya subido: ni se leen ni se rehashean sus bytes');
    const restarted = createUploadedAttachments({ getItem: (k) => memory.get(k) ?? null, setItem: () => undefined });
    await publishQuotationAssets(withAttachment, { ...deps, uploads: restarted });
    assert.equal(reads, readsBefore, 'el registro sobrevive a un reinicio');
    restarted.forgetHashes([prepared.attachment.assetId!.slice(13)]);
    await publishQuotationAssets(withAttachment, { ...deps, uploads: restarted });
    assert.equal(reads, readsBefore + 1, 'tras unknown_document_asset se vuelve a subir');
    // Una imagen nueva que no se pudo subir deja la cotización pendiente; si la base ya la tiene, no hace falta subirla.
    failing = true;
    const logoContent = emptyQuotationContent('2026-11-26', { issuer: { name: 'E', taxId: '', address: '', phone: '', email: '', website: '', logo: PNG } });
    assert.deepEqual((await publishQuotationAssets(logoContent, deps)).pending, ['el logo del emisor']);
    const base = { ...logoContent, issuer: { ...logoContent.issuer, logo: `asset:sha256:${sha(PNG)}` } };
    assert.deepEqual((await publishQuotationAssets(logoContent, { ...deps, base })).pending, [], 'confirmada en la base: se envía su referencia');
    // ── I-a: rechazos definitivos frente a fallos reintentables ──
    const { isPermanentUploadFailure } = await import('../store/sync/quotationAssets');
    const { DocumentAssetUploadError } = await import('../services/documentAssetService');
    const { publishableContent, canonicalQuotationContent } = await import('../store/sync/quotationContent');
    assert.equal(isPermanentUploadFailure(new DocumentAssetUploadError('x', 415)), true);
    assert.equal(isPermanentUploadFailure(new DocumentAssetUploadError('x', 413)), true);
    for (const status of [401, 403, 408, 429, 500, 503]) assert.equal(isPermanentUploadFailure(new DocumentAssetUploadError('x', status)), false, String(status));
    assert.equal(isPermanentUploadFailure(new Error('sin red')), false);
    const issuer = (logo: string) => ({ name: 'E', taxId: '', address: '', phone: '', email: '', website: '', logo });
    // Un JPEG guardado como `.png`: se sube con su tipo real (no falla en cada pasada).
    const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1]);
    const jpegAsPng = `data:image/png;base64,${jpegBytes.toString('base64')}`;
    const sentImages: string[] = [];
    const okDeps = { ...deps, upload: async (dataUrl: string) => { sentImages.push(dataUrl); return 'ok'; } };
    const mislabelled = emptyQuotationContent('2026-11-26', { issuer: issuer(jpegAsPng) });
    const normalizedResult = await publishQuotationAssets(mislabelled, okDeps);
    assert.deepEqual([normalizedResult.pending, normalizedResult.issues], [[], []]);
    assert.equal(sentImages[0], `data:image/jpeg;base64,${jpegBytes.toString('base64')}`, 'normalizado al tipo real');
    const jpegRef = `asset:sha256:${sha(`data:image/jpeg;base64,${jpegBytes.toString('base64')}`)}`;
    assert.equal(publishableContent(mislabelled).issuer.logo, jpegRef, 'viaja la referencia del contenido normalizado');
    // Un SVG con extensión de imagen: no se intenta subir; se publica vacío con un aviso que dice qué hacer.
    const svgLogo = `data:image/png;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64')}`;
    const svgContent = emptyQuotationContent('2026-11-26', { issuer: issuer(svgLogo) });
    sentImages.length = 0;
    const svgResult = await publishQuotationAssets(svgContent, okDeps);
    assert.deepEqual(svgResult.pending, []);
    assert.equal(sentImages.length, 0);
    assert.match(svgResult.issues[0].message, /el logo del emisor.*vuelve a importarla como PNG, JPEG o WebP/);
    assert.equal(publishableContent(svgContent).issuer.logo, '');
    // 415 del servidor: imagen vacía con aviso, adjunto publicado sin su referencia; nada queda pendiente.
    const refusedPng = `data:image/png;base64,${Buffer.concat([PNG_BYTES, Buffer.from('rechazada')]).toString('base64')}`;
    const pdf2 = await pdfWith(3);
    const refusedAttachment = await prepareAttachmentFile({ name: 'cifrado.pdf', bytes: pdf2 }, { id: 'att-415', now });
    assert.ok(refusedAttachment.ok);
    const refusedContent = emptyQuotationContent('2026-11-26', {
      issuer: issuer(refusedPng), attachments: [refusedAttachment.attachment, attachment('ok-other', { origin: 'catalog', assetId: 'uuid' })],
    });
    const refused = await publishQuotationAssets(refusedContent, {
      ...deps, uploads: createUploadedAttachments(null), attachmentBytes: async () => pdf2,
      upload: async () => { throw new DocumentAssetUploadError('Formato no admitido', 415, 'unsupported_asset_type'); },
    });
    assert.deepEqual(refused.pending, [], 'un rechazo definitivo no bloquea la publicación');
    assert.deepEqual(refused.issues.map((i) => [i.kind, i.attachmentId]), [['image', undefined], ['attachment', 'att-415']]);
    assert.match(refused.issues[1].message, /quítalo o reemplázalo/);
    const refusedPublished = publishableContent(refusedContent);
    assert.equal(refusedPublished.issuer.logo, '');
    assert.equal(refusedPublished.attachments[0].assetId, undefined, 'el adjunto rechazado viaja sin referencia');
    assert.equal(refusedPublished.attachments[1].assetId, 'uuid', 'el resto, intacto');
    // publishableContent nunca muta el contenido del store.
    const frozen = emptyQuotationContent('2026-11-26', { design: { ...emptyQuotationContent('2026-11-26').design, signature: { name: 'A', role: '', image: svgLogo }, stampImage: svgLogo } });
    const before = structuredClone(frozen);
    publishableContent(frozen);
    canonicalQuotationContent(frozen);
    assert.deepEqual(frozen, before);
    // ── I-b: emitida → aceptada sin la imagen local de la copia fija: un solo PUT con las referencias de la base ──
    const { planQuotationPush } = await import('../store/sync/quotationContent');
    const signRef = `asset:sha256:${'d'.repeat(64)}`, stampRef = `asset:sha256:${'e'.repeat(64)}`;
    const issuedBase = {
      ...emptyQuotationContent('2026-11-26', { client: { name: 'Hotel', attention: '', taxId: '', phone: '', email: '', address: '' }, items: doc.items.slice(0, 1) }),
      status: 'issued' as const,
    };
    issuedBase.design = { ...issuedBase.design, signature: { name: 'Idali', role: 'Ventas', image: signRef }, stampImage: stampRef };
    const hydratedLocal = { ...issuedBase, status: 'accepted' as const, design: { ...issuedBase.design, signature: { name: 'Idali', role: 'Ventas', image: '' } } };
    delete (hydratedLocal.design as { stampImage?: string }).stampImage;
    const plan = planQuotationPush(issuedBase, hydratedLocal);
    assert.deepEqual(plan.map((p) => p.status), ['accepted'], 'sin reabrir');
    assert.equal(plan[0].design.signature?.image, signRef, 'la firma del servidor se conserva');
    assert.equal(plan[0].design.stampImage, stampRef, 'y el sello');
  }
  // ── Menor 3: una copia en curso protege los bytes de origen ──
  {
    const { trackAttachmentCopy, attachmentCopiesSettled } = await import('../store/sync/attachmentCopies');
    const { attachmentBytesUnused } = await import('../features/quotations/attachments');
    let finish: () => void = () => undefined;
    void trackAttachmentCopy('att-copiando', new Promise<void>((resolve) => { finish = resolve; }));
    assert.equal(attachmentBytesUnused([], attachment('att-copiando')), false, 'mientras se copia, no se borra');
    finish();
    await attachmentCopiesSettled('att-copiando');
    assert.equal(attachmentBytesUnused([], attachment('att-copiando')), true);
  }
});

// Acciones del editor de cotización con el store real (features/quotations/editorActions.ts), sello del membrete que
// emitió la cotización, emisor recortado a sus límites, confirmación del cambio de moneda y la guarda «mirar no
// escribe» sobre el código de editor/.
await section('QuotationEditorActions', async () => {
  const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
  const SEAL_A = 'data:image/png;base64,QUFB';
  const SEAL_B = 'data:image/png;base64,QkJC';
  const company = (extra: Partial<CompanyProfile>): CompanyProfile => ({
    id: 'comp-a', name: 'M&A Electsun SRL', rncOrId: '1-32-04088-2', phone: '809-378-6590', email: 'info@electsun.com.do', address: 'Plaza Toledo',
    website: 'electsun.com.do', logoBase64: PNG, isDefault: true, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', ...extra,
  });
  const client: ClientRecord = { id: 'c-1', kind: 'empresa', name: 'Hotel Brisa', taxId: '131123456', phone: '809-555-1234', email: 'h@brisa.do', address: 'Calle 1', province: '', notes: '', createdAt: '2026-01-01T00:00:00Z' };
  const store = useSimulationStore;
  store.setState({
    syncSettings: { ...store.getState().syncSettings, currentUser: null, authToken: null, autoSyncEnabled: false },
    companies: [company({}), company({ id: 'comp-b', name: 'Otra Empresa SRL', rncOrId: '1-01-00000-1', signatureSealBase64: SEAL_B, isDefault: false })],
    activeCompanyId: 'comp-a', quotations: [], quotationChanges: {}, clients: [client],
  });
  // Dos confirmaciones seguidas parten del contenido guardado más reciente: ninguna pisa a la otra.
  const created = createAndOpenQuotation();
  assert.ok(created.ok);
  const id = (created as { id: string }).id;
  const actions = quotationEditorActions(store.getState, id);
  const stale = store.getState().quotations.find((q) => q.id === id)!; // lo que tenía la última pintura
  assert.equal(actions.edit((c) => setDocumentFields(c, { seller: 'Mayler' })), null);
  assert.equal(actions.edit((c) => setDocumentFields(c, { notes: 'Nota' })), null);
  let saved = store.getState().quotations.find((q) => q.id === id)!;
  assert.equal(saved.seller, 'Mayler');
  assert.equal(saved.notes, 'Nota');
  assert.equal(stale.notes, '', 'la copia de la pintura no se reutiliza');
  assert.equal(actions.edit((c) => c), null, 'sin cambios no se escribe');
  assert.ok(actions.edit((c) => setDocumentFields(c, { validUntil: '1999-01-01' })), 'la validación del store rechaza y se devuelve el mensaje');
  // Elegir un cliente enlaza y copia; quitarlo solo desenlaza.
  assert.equal(actions.edit((c) => ({ ...c, client: { ...c.client, attention: 'Ing. Pérez' } })), null);
  assert.equal(actions.chooseClient(client), null);
  saved = store.getState().quotations.find((q) => q.id === id)!;
  assert.equal(saved.clientId, 'c-1');
  assert.deepEqual(saved.client, { name: 'Hotel Brisa', attention: '', taxId: '131123456', phone: '809-555-1234', email: 'h@brisa.do', address: 'Calle 1', role: 'cliente' });
  assert.equal(actions.edit((c) => ({ ...c, client: { ...c.client, phone: '829' } })), null);
  assert.equal(actions.chooseClient(null), null);
  saved = store.getState().quotations.find((q) => q.id === id)!;
  assert.equal(saved.clientId, undefined);
  assert.equal(saved.client.phone, '829', 'quitar el enlace no reescribe los datos impresos');
  // «Actualizar desde el membrete» reemplaza el emisor impreso.
  store.setState({ companies: [company({ name: 'M&A Electsun S.R.L.', phone: '809-000-0000' })] });
  assert.equal(actions.refreshIssuer(store.getState().companies[0]), null);
  saved = store.getState().quotations.find((q) => q.id === id)!;
  assert.equal(saved.issuer.phone, '809-000-0000');
  assert.equal(actions.refreshIssuer(company({ logoBase64: 'data:image/svg+xml;base64,PHN2Zz4=' })), null, 'un logo no admitido se omite');
  assert.equal(store.getState().quotations.find((q) => q.id === id)!.issuer.logo, '');
  // Un membrete con datos por encima de los límites nunca impide crear la cotización: se recortan.
  store.setState({ companies: [company({ phone: '8'.repeat(100), address: 'a'.repeat(900), name: 'N'.repeat(400), rncOrId: '1'.repeat(40) })], activeCompanyId: 'comp-a' });
  const big = createAndOpenQuotation();
  assert.ok(big.ok, big.ok ? '' : big.error);
  const bigIssuer = store.getState().quotations.find((q) => q.id === (big as { id: string }).id)!.issuer;
  assert.equal(bigIssuer.phone.length, QUOTATION_LIMITS.phone);
  assert.equal(bigIssuer.address.length, QUOTATION_LIMITS.address);
  assert.equal(bigIssuer.name.length, QUOTATION_LIMITS.label);
  assert.equal(bigIssuer.taxId.length, QUOTATION_LIMITS.taxId);
  assert.equal(issuerFromCompany(company({ name: '  Electsun  ' })).name, 'Electsun');
  // Sello: el del membrete que emitió la cotización (RNC normalizado; sin RNC, nombre normalizado), nunca el activo.
  const companies = [company({ signatureSealBase64: SEAL_A }), company({ id: 'comp-b', name: 'Otra Empresa SRL', rncOrId: '1-01-00000-1', signatureSealBase64: SEAL_B })];
  assert.equal(stampForIssuer(companies, { name: 'Cualquiera', taxId: '132040882' }), SEAL_A, 'RNC sin guiones');
  assert.equal(stampForIssuer(companies, { name: 'M&A Electsun SRL', taxId: '1-01-00000-1' }), SEAL_B, 'manda el RNC');
  assert.equal(stampForIssuer(companies, { name: 'otra  empresa srl', taxId: '' }), SEAL_B, 'sin RNC, por nombre normalizado');
  assert.equal(stampForIssuer(companies, { name: 'Tercera SRL', taxId: '' }), null, 'sin coincidencia, sin sello');
  assert.equal(stampForIssuer(companies, { name: 'M&A Electsun SRL', taxId: '9-99-99999-9' }), null, 'RNC distinto: sin sello aunque coincida el nombre');
  assert.equal(companyForIssuer(companies, { name: '', taxId: '' }), undefined);
  // Cambio de moneda: se confirma solo con importes que convertir, y el mensaje lo explica.
  const empty = emptyQuotationContent('2026-11-26', { exchangeRate: 58.75 });
  assert.equal(currencyChangeSummary(empty, 'USD').needsConfirmation, false);
  const priced = { ...empty, items: [{ id: 'a', kind: 'item' as const, description: 'x', quantity: 1, unit: 'UD', unitPriceCents: 1000, discountPct: 0, taxable: true }], discounts: [{ id: 'd', label: '', type: 'fixed' as const, value: 500 }] };
  const summary = currencyChangeSummary(priced, 'USD');
  assert.equal(summary.needsConfirmation, true);
  for (const text of ['dólares (US$)', '58.75', '1 precio', '1 descuento fijo', 'redondearán']) assert.ok(summary.message.includes(text), `mensaje: ${text}`);
  // Guarda: mirar nunca escribe. Ningún efecto del editor llama a un escritor del store (estilo testNoProjectEditRulesOutsideModule).
  const WRITERS = /\b(?:updateQuotationRecord|setQuotationStatus|linkQuotationToClient|createQuotationRecord|deleteQuotationRecord|duplicateQuotationRecord|moveQuotationToFolder|resolveQuotationConflict|edit|refreshIssuer|chooseClient|commit|onCommit)\s*\(/;
  const editorDir = path.join(process.cwd(), 'src/components/quotations/editor');
  const effectBodies = (source: string): string[] => {
    const bodies: string[] = [];
    for (const match of source.matchAll(/\buse(?:Layout)?Effect\s*\(/g)) {
      let depth = 0;
      let end = match.index! + match[0].length - 1;
      for (; end < source.length; end++) {
        if (source[end] === '(') depth++;
        else if (source[end] === ')' && --depth === 0) break;
      }
      bodies.push(source.slice(match.index!, end + 1));
    }
    return bodies;
  };
  const offenders: string[] = [];
  for (const file of readdirSync(editorDir).filter((f) => /\.tsx?$/.test(f))) {
    for (const body of effectBodies(readFileSync(path.join(editorDir, file), 'utf8'))) if (WRITERS.test(body)) offenders.push(`${file}: ${body.slice(0, 80)}`);
  }
  assert.deepEqual(offenders, [], 'un efecto del editor escribe en el store');
  // el detector funciona
  assert.equal(effectBodies('useEffect(() => { updateQuotationRecord(id, {}); }, [id]);').some((b) => WRITERS.test(b)), true);
  assert.equal(effectBodies('useEffect(() => { if (!q) closeQuotation(); }, [q]);').some((b) => WRITERS.test(b)), false);
});

// Editor de cotización (src/components/quotations/editor/): borrador editable, bloqueada en solo lectura con
// «Reabrir para editar», LECTOR siempre en solo lectura, y mirar nunca escribe.
await section('QuotationEditorView', async () => {
  registerHooks({ load: (url, context, next) => (url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context)) });
  const { useSimulationStore } = await import('../store/useSimulationStore');
  const { QuotationEditorView } = await import('../components/quotations/editor/QuotationEditorView');
  const { quotationSaveStatus } = await import('../components/quotations/editor/saveStatus');
  const record = (extra: Partial<QuotationRecord> = {}): QuotationRecord => ({
    ...emptyQuotationContent('2026-11-23', {
      exchangeRate: 60,
      seller: 'Mayler Capellán',
      client: { name: 'Sr. Miguel Bona', attention: '', taxId: '', phone: '829-696-9863', email: '', address: '' },
      items: [{ id: 'l1', kind: 'item', description: 'Breaker europeo 63 A / 2P', quantity: 1, unit: 'UD', unitPriceCents: 98000, discountPct: 0, taxable: true }],
    }),
    id: 'q-1', number: 'COT-2026-0147', version: 0, baseVersion: 0, createdById: '', createdBy: 'Local', createdAt: '2026-11-23T00:00:00.000Z', updatedAt: '2026-11-23T00:00:00.000Z',
    ...extra,
  });
  const reader = { id: 'u-r', name: 'Lucía', email: 'l@example.invalid', role: 'LECTOR', organizationId: 'org-a' };
  const setup = (quotation: QuotationRecord, currentUser: typeof reader | null = null) => {
    useSimulationStore.setState({
      quotations: [quotation], quotationChanges: {}, activeQuotationId: quotation.id, activeView: 'quotation-editor', sidebarTheme: 'light',
      syncSettings: { ...useSimulationStore.getState().syncSettings, currentUser: currentUser as never, authToken: currentUser ? 'synthetic' : null, autoSyncEnabled: false },
    });
    // renderToStaticMarkup lee el estado inicial del store (getServerSnapshot): se alinea con el actual.
    Object.assign(useSimulationStore.getInitialState(), useSimulationStore.getState());
  };
  const render = () => renderToStaticMarkup(React.createElement(QuotationEditorView));
  const inputs = (html: string) => html.match(/<(input|textarea)\b[^>]*>/g) ?? [];
  const editable = (html: string) => inputs(html).filter((tag) => !/\b(readonly|disabled)=""/.test(tag) && !/type="search"/.test(tag));
  // Línea descriptiva con cantidad 0 (p. ej. la fila «Incluye descuento…» de una conversión): campo vacío con indicación,
  // no «0»; teclear un número sigue funcionando y vaciarlo vuelve a 0.
  {
    const { parseNumberDraft } = await import('../components/quotations/editor/fields');
    setup(record({ items: [
      { id: 'l1', kind: 'item', description: 'Sistema', quantity: 1, unit: 'UD', unitPriceCents: 98000, discountPct: 0, taxable: false },
      { id: 'l2', kind: 'detail', description: 'Incluye descuento: Cierre −RD$ 10.00', quantity: 0, unit: '', unitPriceCents: 0, discountPct: 0, taxable: false },
    ] }));
    const html = render();
    const quantity = (n: number) => {
      const id = new RegExp(`<label for="([^"]+)"[^>]*>Cantidad de la línea ${n}<`).exec(html)?.[1];
      return id ? inputs(html).find((tag) => tag.includes(`id="${id}"`)) : undefined;
    };
    assert(quantity(2), 'campo de cantidad de la línea descriptiva');
    assert.match(quantity(2)!, /value=""/, 'vacío, no «0»');
    assert.match(quantity(2)!, /placeholder="—"/);
    assert.match(quantity(1)!, /value="1"/, 'una línea con precio sigue mostrando su cantidad');
    assert.equal(parseNumberDraft('', (n) => n, true), 0, 'vaciarlo vuelve a 0');
    assert.equal(parseNumberDraft('  ', (n) => n, true), 0);
    assert.equal(parseNumberDraft('3', (n) => n, true), 3, 'teclear un número sigue funcionando');
    assert.equal(parseNumberDraft('', (n) => n, false), null, 'en los demás campos vacío sigue siendo inválido');
  }
  // Borrador: campos editables, emitir, sin «Guardar», vista previa en vivo con la hoja.
  setup(record());
  const draft = render();
  assert.ok(draft.includes('COT-2026-0147'));
  assert.ok(draft.includes('Borrador'));
  assert.ok(draft.includes('Emitir cotización'));
  assert.ok(!draft.includes('Reabrir para editar'));
  assert.ok(!/>\s*Guardar\s*</.test(draft), 'no hay botón Guardar');
  assert.ok(editable(draft).length >= 10, `campos editables en borrador (${editable(draft).length})`);
  for (const label of ['Vendedor', 'Fecha de emisión', 'Válida hasta', 'Tasa del dólar', 'Nombre', 'Atención', 'RNC o cédula', 'Teléfono', 'Correo', 'Dirección', 'Condiciones de pago', 'Notas']) {
    assert.ok(draft.includes(`>${label}</label>`) || draft.includes(`>${label}<`), `etiqueta ${label}`);
  }
  assert.ok(draft.includes('Ítem libre') && draft.includes('Línea descriptiva') && draft.includes('Del catálogo de equipos'));
  assert.ok(draft.includes('aria-label="Subir línea 1"') && draft.includes('aria-label="Bajar línea 1"'), 'reordenar con botones accesibles');
  assert.ok(draft.includes('Peso dominicano (RD$)') && draft.includes('Bandera de República Dominicana'));
  assert.ok(draft.includes('980.00'), 'total de línea y resumen');
  assert.ok(draft.includes('1,156.40'), 'total calculado con computeQuotationTotals (980 + 18 %)');
  assert.ok(draft.includes('data-quotation-page="1"'), 'vista previa con la hoja real');
  assert.ok(draft.includes('Página 1 de 1'));
  assert.ok(draft.includes('Descargar PDF'));
  assert.ok(draft.includes('Guardado en este equipo'), 'estado de guardado honesto en modo local');
  assert.ok(draft.includes('role="tablist"') && draft.includes('>Plantilla y firmas<') && draft.includes('>Adjuntos<'), 'pestañas Contenido, Plantilla y firmas, Adjuntos');
  assert.ok(/role="tab"[^>]*aria-selected="true"[^>]*>.*?Contenido/.test(draft), 'Contenido abierta al entrar');
  // Emisor de solo lectura con la acción explícita en borrador.
  assert.ok(draft.includes('>Emisor<') && draft.includes('Actualizar desde el membrete'));
  // Orden del tabulador en cada línea: descripción → cantidad → precio → ITBIS → «…» → unidad → descuento → acciones.
  const order = ['Descripción de la línea 1', 'Cantidad de la línea 1', 'Precio unitario de la línea 1', 'ITBIS de la línea 1', 'Más opciones de la línea 1', '>Unidad<', '>Descuento<', 'Subir línea 1', 'Quitar línea 1'].map((text) => draft.indexOf(text));
  assert.ok(order.every((at, i) => at > 0 && (i === 0 || at > order[i - 1])), `orden de la línea: ${order.join(', ')}`);
  // La moneda son botones con aria-pressed, no un grupo de radio que cambia con las flechas.
  assert.ok(draft.includes('aria-pressed="true"') && !draft.includes('role="radiogroup"'));
  // Toda referencia aria-describedby apunta a un elemento presente.
  const describedRefs = (html: string) => [...html.matchAll(/aria-describedby="([^"]+)"/g)].flatMap((m) => m[1].split(' '));
  for (const ref of describedRefs(draft)) assert.ok(draft.includes(`id="${ref}"`), `aria-describedby sin destino: ${ref}`);
  // Bloqueada (emitida): solo lectura, explicación y «Reabrir para editar».
  setup(record({ status: 'issued' }));
  const issued = render();
  assert.ok(issued.includes('Emitida'));
  assert.ok(issued.includes('Reabrir para editar'));
  assert.ok(!issued.includes('Emitir cotización'));
  assert.equal(editable(issued).length, 0, `sin campos editables: ${editable(issued).join(' ')}`);
  assert.ok(!issued.includes('Ítem libre'), 'sin acciones de edición');
  assert.ok(issued.includes('Descargar PDF'), 'se puede descargar');
  assert.ok(!issued.includes('Actualizar desde el membrete'), 'el emisor no se actualiza fuera de borrador');
  for (const ref of describedRefs(issued)) assert.ok(issued.includes(`id="${ref}"`), `aria-describedby sin destino en solo lectura: ${ref}`);
  // Aceptada: bloqueada y sin reabrir (no es una transición permitida).
  setup(record({ status: 'accepted' }));
  const accepted = render();
  assert.ok(!accepted.includes('Reabrir para editar'));
  assert.equal(editable(accepted).length, 0);
  // LECTOR: solo lectura aunque sea borrador, y sin acciones de estado.
  setup(record(), reader);
  const readOnly = render();
  assert.equal(editable(readOnly).length, 0);
  assert.ok(!readOnly.includes('Emitir cotización') && !readOnly.includes('Reabrir para editar'));
  assert.ok(readOnly.includes('Solo lectura'));
  // Sin cotización activa (o ya borrada): no dibuja nada ni escribe (el efecto vuelve al catálogo con closeQuotation).
  setup(record());
  useSimulationStore.setState({ activeQuotationId: 'q-borrada' });
  Object.assign(useSimulationStore.getInitialState(), useSimulationStore.getState());
  const missingBefore = JSON.stringify(useSimulationStore.getState().quotations);
  assert.equal(render(), '');
  assert.equal(JSON.stringify(useSimulationStore.getState().quotations), missingBefore);
  // Estado de guardado leído de quotationChanges.
  const online = { online: true, version: 3 };
  assert.equal(quotationSaveStatus(undefined, { online: false, version: 0 }).label, 'Guardado en este equipo');
  assert.equal(quotationSaveStatus(undefined, online).label, 'Publicado');
  assert.equal(quotationSaveStatus({ revision: 'r', baseVersion: 3 }, online).label, 'Pendiente de publicar');
  assert.equal(quotationSaveStatus({ revision: 'r', baseVersion: 3, serverQuotation: record() }, online).tone, 'error');
  assert.match(quotationSaveStatus({ revision: 'r', baseVersion: 3, serverDeleted: true }, online).label, /Conflicto/);
  assert.match(quotationSaveStatus({ revision: 'r', baseVersion: 3, rejected: { revision: 'r', status: 422, error: 'Fecha inválida' } }, online).label, /Rechazad/);
  assert.equal(quotationSaveStatus({ revision: 'r2', baseVersion: 3, rejected: { revision: 'r', status: 422, error: 'x' } }, online).label, 'Pendiente de publicar', 'un rechazo viejo no cuenta tras una edición nueva');
  // ── Pestañas «Plantilla y firmas» y «Adjuntos», y el gestor de plantillas, firmas y sellos ──
  const { DesignTab } = await import('../components/quotations/editor/DesignTab');
  const { AttachmentsTab } = await import('../components/quotations/editor/AttachmentsTab');
  const { QuotationLibraryView } = await import('../components/quotations/library/QuotationLibraryView');
  const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
  const meta = { version: 0, baseVersion: 0, createdById: '', createdBy: '', createdAt: '2026-11-23T00:00:00Z', updatedAt: '2026-11-23T00:00:00Z' };
  const templates = [{ ...meta, id: 't1', name: 'Electsun clásica', description: '', design: { layout: 'clasica' as const, accent: '#087b58', typography: 'sans' as const, showSignature: true, showStamp: true }, notes: '', paymentTerms: '', validityDays: 15, isDefault: true }];
  const signatures = [{ ...meta, id: 's1', kind: 'signature' as const, name: 'Idali Candelario', role: 'Ventas', image: PNG, isDefault: true }];
  const content = { ...record(), design: { ...record().design, templateId: 't1' } };
  const designProps = { content, edit: () => null, templates, signatures, saveTemplate: () => null, openLibrary: () => undefined };
  const design = renderToStaticMarkup(React.createElement(DesignTab, { ...designProps, readOnly: false, canSaveTemplate: true }));
  for (const text of ['Gestionar plantillas', 'Electsun clásica', 'Predeterminada', 'Color de acento', 'Tipografía de títulos', 'Idali Candelario', 'Ventas', 'Mostrar la firma en el documento', 'Sello de la empresa', 'Guardar este diseño como plantilla', 'Clásica', 'Banda', 'Minimal']) {
    assert.ok(design.includes(text), `diseño: ${text}`);
  }
  assert.ok(design.includes('role="switch"') && design.includes('aria-checked="true"'), 'interruptores de firma y sello');
  assert.ok(design.includes('aria-label="Verde Electsun"') && design.includes('type="color"'), 'paleta y color personalizado');
  assert.ok(/aria-pressed="true"[^>]*>.*?Electsun clásica/.test(design), 'la plantilla enlazada se marca');
  const lockedDesign = renderToStaticMarkup(React.createElement(DesignTab, { ...designProps, readOnly: true, canSaveTemplate: false }));
  assert.ok(!lockedDesign.includes('Guardar este diseño como plantilla'), 'LECTOR: sin guardar plantilla');
  assert.ok((lockedDesign.match(/<button\b[^>]*>/g) ?? []).filter((b) => /aria-pressed|role="switch"/.test(b)).every((b) => b.includes('disabled=""')), 'bloqueada: diseño sin cambios');
  const withAttachments = { ...content, attachments: [
    { id: 'a1', fileName: 'plano.pdf', fileSize: 2_400_000, pageCount: 3, title: 'Plano de la instalación', uploadedAt: '2026-11-23T00:00:00Z', mode: 'include' as const, origin: 'manual' as const },
    { id: 'a2', fileName: 'ficha.pdf', fileSize: 0, pageCount: 0, title: 'Ficha técnica — Panel', uploadedAt: '2026-11-23T00:00:00Z', mode: 'related' as const, origin: 'catalog' as const, assetId: 'x' },
  ] };
  const attachmentsHtml = renderToStaticMarkup(React.createElement(AttachmentsTab, { quotationId: 'q-1', content: withAttachments, readOnly: false, edit: () => null, catalog: [] }));
  for (const text of ['Agregar documentos', 'Desde el equipo', 'Fichas del catálogo', 'Documentos de esta cotización', '1 en el PDF · 1 aparte', 'Plano de la instalación', '3 páginas', '2.3 MB', 'Catálogo de equipos', 'Páginas por confirmar', 'Dentro del PDF', 'Archivo aparte en el correo']) {
    assert.ok(attachmentsHtml.includes(text), `adjuntos: ${text}`);
  }
  assert.ok(attachmentsHtml.includes('aria-label="Subir adjunto 2"') && attachmentsHtml.includes('aria-label="Quitar adjunto 1"'), 'reordenar y quitar con nombre accesible');
  assert.ok(/Fichas del catálogo<\/button>/.test(attachmentsHtml) && /disabled=""[^>]*>[^<]*<svg[^>]*>.*?Fichas del catálogo/.test(attachmentsHtml), 'sin fichas en el catálogo, el botón se desactiva');
  const lockedAttachments = renderToStaticMarkup(React.createElement(AttachmentsTab, { quotationId: 'q-1', content: withAttachments, readOnly: true, edit: () => null, catalog: [] }));
  assert.ok(!lockedAttachments.includes('Agregar documentos') && !lockedAttachments.includes('Quitar adjunto'), 'bloqueada: no se agregan ni se quitan adjuntos');
  assert.ok(editable(lockedAttachments).length === 0, 'bloqueada: títulos de solo lectura');
  useSimulationStore.setState({ activeView: 'quotation-library', quotationLibrarySection: 'templates', quotationLibrary: { templates: { items: templates, changes: {}, deletions: [], cursor: null }, signatures: { items: signatures, changes: {}, deletions: [], cursor: null } } });
  Object.assign(useSimulationStore.getInitialState(), useSimulationStore.getState());
  const library = renderToStaticMarkup(React.createElement(QuotationLibraryView));
  for (const text of ['Plantillas, firmas y sellos', 'Nueva plantilla', 'Electsun clásica', 'Predeterminada', 'Duplicar', 'Editar', 'Guardadas en este equipo']) assert.ok(library.includes(text), `gestor: ${text}`);
  useSimulationStore.setState({ quotationLibrarySection: 'signatures' });
  Object.assign(useSimulationStore.getInitialState(), useSimulationStore.getState());
  const signaturesHtml = renderToStaticMarkup(React.createElement(QuotationLibraryView));
  for (const text of ['Importar firma', 'Importar sello', 'Firmas', 'Sellos', 'Idali Candelario', 'Reemplazar']) assert.ok(signaturesHtml.includes(text), `firmas: ${text}`);
  setup(record(), reader);
  useSimulationStore.setState({ activeView: 'quotation-library', quotationLibrarySection: 'templates' });
  Object.assign(useSimulationStore.getInitialState(), useSimulationStore.getState());
  const readerLibrary = renderToStaticMarkup(React.createElement(QuotationLibraryView));
  assert.ok(readerLibrary.includes('Solo lectura') && !readerLibrary.includes('Nueva plantilla') && !readerLibrary.includes('Duplicar'), 'LECTOR: el gestor es de solo lectura');
});

// Correo de la cotización (docs/QUOTATION_EDITOR.md#correo): asunto y cuerpo generados por una función pura, enlace
// `mailto:` sin inyección de cabeceras y con tope de longitud, lista de adjuntos (el PDF con sus incluidos y los
// «solo relacionado» aparte), enlaces externos permitidos y render del conmutador «PDF | Correo» y de la vista de
// correo en borrador, emitida y LECTOR. Mirar el correo nunca escribe en el store.
await section('QuotationEmail', async () => {
  registerHooks({ load: (url, context, next) => (url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context)) });
  const {
    EMPTY_EMAIL_DRAFT, MAILTO_MAX_LENGTH, SUBJECT_MAX_CHARS, buildMailtoUrl, editEmailDraft, emailDraftView, isValidEmailAddress, limitSubject,
    quotationEmailAttachments, quotationEmailBody, quotationEmailContext, quotationEmailRecipient, quotationEmailSignature, quotationEmailSummary,
    quotationEmailText, resetEmailDraft, summarizePaymentTerms,
  } = await import('../features/quotations/quotationEmail');
  const { openExternalUrl } = await import('../utils/openExternalUrl');
  const base = (overrides: Partial<QuotationContent> = {}) => emptyQuotationContent('2026-11-23', {
    exchangeRate: 60,
    seller: 'Mayler Capellán',
    projectLabel: 'Alimentación de planta eléctrica',
    validUntil: '2026-12-08',
    paymentTerms: '70% con la orden, 30% al concluir',
    client: { name: 'Sr. Miguel Bona', attention: '', taxId: '', phone: '829-696-9863', email: 'miguel@example.com', address: '' },
    issuer: { name: 'M&A Electsun SRL', taxId: '1-31-00000-1', address: '', phone: '809-378-6590', email: 'ventas@example.com', website: '', logo: '' },
    items: [{ id: 'l1', kind: 'item', description: 'Breaker europeo 63 A / 2P', quantity: 1, unit: 'UD', unitPriceCents: 98000, discountPct: 0, taxable: true }],
    ...overrides,
  });
  const source = (number: string | null, overrides: Partial<QuotationContent> = {}) => ({ ...base(overrides), number });
  // --- Asunto y cuerpo ---------------------------------------------------------------------------------------------
  const issued = source('COT-2026-0147');
  const text = quotationEmailText(issued);
  assert.equal(text.subject, 'Cotización COT-2026-0147 — M&A Electsun SRL');
  assert.ok(text.opening.startsWith('Hola, Sr. Miguel Bona:'), text.opening);
  assert.ok(text.opening.includes('Adjuntamos la cotización'), 'redacción de una emitida');
  assert.equal(text.closing, 'Quedamos atentos a cualquier consulta.');
  const summary = quotationEmailSummary(issued);
  assert.equal(summary.reference, 'COT-2026-0147');
  assert.equal(summary.total, 'RD$ 1,156.40', 'total con computeQuotationTotals (980 + ITBIS) y moneda');
  assert.deepEqual(summary.rows.map((r) => r.label), ['Proyecto', 'Válida hasta', 'Forma de pago']);
  assert.equal(summary.rows[1].value, '8 dic 2026');
  assert.deepEqual(quotationEmailSignature(issued), ['Mayler Capellán', 'M&A Electsun SRL · 809-378-6590']);
  const body = quotationEmailBody(text, summary, quotationEmailSignature(issued));
  for (const piece of ['Hola, Sr. Miguel Bona:', 'Cotización: COT-2026-0147', 'Total: RD$ 1,156.40', 'Proyecto: Alimentación de planta eléctrica', 'Válida hasta: 8 dic 2026', 'Forma de pago: 70% con la orden, 30% al concluir', 'Quedamos atentos', 'Mayler Capellán\nM&A Electsun SRL · 809-378-6590']) {
    assert.ok(body.includes(piece), `cuerpo: ${piece}`);
  }
  assert.ok(!/[\u{1F300}-\u{1FAFF}]/u.test(body), 'sin emojis');
  assert.ok(body.indexOf('Hola') < body.indexOf('Total:') && body.indexOf('Total:') < body.indexOf('Quedamos'), 'orden: saludo, resumen, despedida');
  // Sin número: «Borrador», redacción coherente.
  const draft = source(null);
  const draftText = quotationEmailText(draft);
  assert.equal(draftText.subject, 'Cotización en borrador — M&A Electsun SRL');
  assert.ok(draftText.opening.includes('el borrador de la cotización'), draftText.opening);
  assert.equal(quotationEmailSummary(draft).reference, 'Borrador');
  assert.ok(!quotationEmailBody(draftText, quotationEmailSummary(draft), []).includes('null'));
  // Atención: se saluda a la persona; sin cliente: saludo genérico; sin emisor: el asunto no queda colgando.
  assert.ok(quotationEmailText(source('COT-2026-0001', { client: { ...base().client, name: 'Hotel Caribe SRL', attention: 'Ing. Laura Peña' } })).opening.startsWith('Hola, Ing. Laura Peña:'));
  const anonymous = source('COT-2026-0001', { client: { name: '', attention: '', taxId: '', phone: '', email: '', address: '' }, issuer: { ...base().issuer, name: '', phone: '' }, seller: '', projectLabel: '', validUntil: null, paymentTerms: '' });
  assert.ok(quotationEmailText(anonymous).opening.startsWith('Hola:'));
  assert.equal(quotationEmailText(anonymous).subject, 'Cotización COT-2026-0001');
  assert.deepEqual(quotationEmailSummary(anonymous).rows, [], 'sin proyecto, vigencia ni condiciones no hay filas');
  assert.deepEqual(quotationEmailSignature(anonymous), []);
  assert.ok(!/undefined|null|: \n/.test(quotationEmailBody(quotationEmailText(anonymous), quotationEmailSummary(anonymous), [])));
  // Sin emisor pero con proyecto: el asunto nombra el proyecto.
  assert.equal(quotationEmailText(source('COT-2026-0002', { issuer: { ...base().issuer, name: '' } })).subject, 'Cotización COT-2026-0002 — Alimentación de planta eléctrica');
  // USD.
  const usd = source('COT-2026-0003', { currency: 'USD', items: [{ id: 'l1', kind: 'item', description: 'Panel', quantity: 2, unit: 'UD', unitPriceCents: 1845000, discountPct: 0, taxable: false }] });
  assert.equal(quotationEmailSummary(usd).total, 'US$ 36,900.00');
  // Condiciones de pago resumidas: primera línea, acotada por palabra con «…».
  assert.equal(summarizePaymentTerms('70% con la orden\n30% al concluir'), '70% con la orden…');
  assert.equal(summarizePaymentTerms('   '), '');
  const longTerms = summarizePaymentTerms('Pago '.repeat(80));
  assert.ok(longTerms.length <= 121 && longTerms.endsWith('…'), longTerms);
  // Textos largos: el asunto se acota y nunca lleva saltos de línea.
  const longSubject = quotationEmailText(source('COT-2026-0004', { issuer: { ...base().issuer, name: 'Empresa\nmuy larga '.repeat(40) } })).subject;
  assert.ok(Array.from(longSubject).length <= 200 && !/[\r\n]/.test(longSubject) && longSubject.endsWith('…'), longSubject);
  // --- Destinatario ------------------------------------------------------------------------------------------------
  assert.equal(isValidEmailAddress('miguel@example.com'), true);
  for (const bad of ['', 'miguel', 'a@b', 'a b@c.com', 'a@b.com,c@d.com', 'a@b.com\r\nBcc: x@y.com', 'a@b.com?cc=x@y.com', '<a@b.com>', 'a@@b.com', `${'a'.repeat(250)}@b.com`]) {
    assert.equal(isValidEmailAddress(bad), false, `inválido: ${JSON.stringify(bad)}`);
  }
  assert.deepEqual(quotationEmailRecipient({ ...base().client, email: '  miguel@example.com \n' }), { address: 'miguel@example.com', valid: true });
  assert.deepEqual(quotationEmailRecipient({ ...base().client, email: '' }), { address: '', valid: false });
  assert.equal(quotationEmailRecipient({ ...base().client, email: 'miguel@example' }).valid, false);
  // --- mailto: -----------------------------------------------------------------------------------------------------
  const plain = buildMailtoUrl({ to: 'miguel@example.com', subject: 'Cotización COT-2026-0147 — M&A', body: 'Hola:\n\nLínea 2 & más' });
  assert.equal(plain.truncated, false);
  assert.equal(plain.recipientIncluded, true);
  assert.ok(plain.url.startsWith('mailto:miguel@example.com?subject='), plain.url);
  const parsed = new URL(plain.url);
  assert.equal(parsed.searchParams.get('subject'), 'Cotización COT-2026-0147 — M&A');
  assert.equal(parsed.searchParams.get('body'), 'Hola:\r\n\r\nLínea 2 & más', 'saltos de línea como CRLF y & codificado');
  assert.ok(plain.url.includes('%0D%0A') && !/[\r\n ]/.test(plain.url), 'sin saltos ni espacios crudos');
  assert.equal([...plain.url.matchAll(/[?&](\w+)=/g)].map((m) => m[1]).join(','), 'subject,body', 'solo asunto y cuerpo');
  // Inyección de cabeceras: saltos en el asunto se vuelven espacios; un destinatario con cabeceras se descarta.
  const injected = buildMailtoUrl({ to: 'a@b.com\r\nBcc: espia@example.com', subject: 'Hola\r\nBcc: espia@example.com', body: 'x' });
  assert.equal(injected.recipientIncluded, false);
  assert.ok(injected.url.startsWith('mailto:?subject='), injected.url);
  assert.equal(new URL(injected.url).searchParams.get('subject'), 'Hola Bcc: espia@example.com');
  assert.ok(!/bcc=|cc=/i.test(injected.url.replace(/subject=[^&]*/, '')), 'no aparece una cabecera nueva');
  assert.equal(buildMailtoUrl({ to: 'a@b.com?cc=x@y.com', subject: 's', body: 'b' }).recipientIncluded, false);
  assert.equal(buildMailtoUrl({ to: 'no-es-correo', subject: 's', body: 'b' }).url.startsWith('mailto:?'), true);
  // No ASCII y emoji: se codifican en UTF-8 y vuelven intactos.
  const unicode = buildMailtoUrl({ to: '', subject: 'Señor Peña ☀️', body: 'Año 2026 😀 ñandú' });
  assert.equal(new URL(unicode.url).searchParams.get('subject'), 'Señor Peña ☀️');
  assert.equal(new URL(unicode.url).searchParams.get('body'), 'Año 2026 😀 ñandú');
  // Un sustituto suelto (texto pegado dañado) no rompe la codificación.
  assert.doesNotThrow(() => buildMailtoUrl({ to: '', subject: 'a\uD800b', body: 'c\uDC00d' }));
  // Tope de longitud: el cuerpo se recorta por puntos de código, nunca parte un emoji, y avisa.
  const huge = buildMailtoUrl({ to: 'miguel@example.com', subject: 'Cotización', body: '😀 Línea de texto bastante larga.\n'.repeat(400) });
  assert.equal(huge.truncated, true);
  assert.ok(huge.url.length <= MAILTO_MAX_LENGTH, `${huge.url.length} ≤ ${MAILTO_MAX_LENGTH}`);
  const hugeBody = new URL(huge.url).searchParams.get('body') ?? '';
  assert.ok(hugeBody.startsWith('😀 Línea'), 'conserva el principio');
  assert.ok(hugeBody.includes('pega aquí el mensaje completo'), 'aviso de pegar el mensaje copiado');
  assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(hugeBody), 'sin emoji partido');
  const hugeSubject = buildMailtoUrl({ to: '', subject: '😀'.repeat(500), body: 'b' });
  assert.ok(hugeSubject.url.length <= MAILTO_MAX_LENGTH, 'un asunto enorme también cabe');
  assert.equal(buildMailtoUrl({ to: '', subject: 's', body: 'b'.repeat(100) }, 60).truncated, true, 'tope configurable');
  // Sin sitio para el cuerpo (la nota no cabe): el asunto también se acota y el enlace respeta el tope.
  for (const max of [40, 25, 16]) {
    const tight = buildMailtoUrl({ to: '', subject: 'Cotización COT-2026-0147 — M&A Electsun SRL', body: 'Hola'.repeat(50) }, max);
    assert.ok(tight.truncated && tight.url.length <= max, `tope ${max}: ${tight.url.length}`);
    assert.equal(isOpenableExternalUrl(tight.url), true, 'sigue siendo un mailto: permitido');
  }
  const tightTo = buildMailtoUrl({ to: 'miguel@example.com', subject: 'Asunto largo de prueba', body: 'x'.repeat(500) }, 40);
  assert.ok(tightTo.url.length <= 40 && tightTo.url.startsWith('mailto:miguel@example.com?subject='), tightTo.url);
  // Todo enlace que arma el constructor pasa la lista blanca del proceso principal.
  for (const built of [plain, injected, unicode, huge, hugeSubject]) assert.equal(isOpenableExternalUrl(built.url), true, built.url.slice(0, 60));
  // --- Adjuntos ------------------------------------------------------------------------------------------------------
  const attachment = (id: string, mode: QuotationAttachment['mode'], fileName: string): QuotationAttachment => ({ id, fileName, fileSize: 1000, pageCount: 1, title: `Título ${id}`, uploadedAt: '2026-11-23T00:00:00.000Z', mode, origin: 'manual' });
  const files = quotationEmailAttachments('COT-2026-0147', [attachment('a1', 'include', 'ficha.pdf'), attachment('a2', 'related', 'plano.png'), attachment('a3', 'include', 'otra.pdf'), attachment('a4', 'related', '')]);
  assert.deepEqual(files.map((f) => f.id), ['quotation-pdf', 'a2', 'a4'], 'clave estable por id');
  assert.deepEqual(files.map((f) => [f.name, f.kind, f.separate]), [['COT-2026-0147.pdf', 'PDF', false], ['plano.png', 'PNG', true], ['Título a4', 'PDF', true]]);
  assert.ok(files[0].note.includes('2 adjuntos'), `el PDF dice qué incluye: ${files[0].note}`);
  assert.equal(quotationEmailAttachments(null, [])[0].name, 'Cotizacion-borrador.pdf', 'nombre real de exportación sin número');
  assert.equal(quotationEmailAttachments(null, []).length, 1);
  // Dos adjuntos con el mismo nombre de archivo: dos entradas con claves distintas.
  const twins = quotationEmailAttachments('COT-2026-0147', [attachment('f1', 'related', 'ficha.pdf'), attachment('f2', 'related', 'ficha.pdf')]);
  assert.deepEqual(twins.map((f) => [f.id, f.name]), [['quotation-pdf', 'COT-2026-0147.pdf'], ['f1', 'ficha.pdf'], ['f2', 'ficha.pdf']]);
  // --- Texto editado para este envío (lógica pura de la vista) -------------------------------------------------------
  const ctx = quotationEmailContext(issued);
  const defaults = quotationEmailText(issued);
  assert.deepEqual(emailDraftView(EMPTY_EMAIL_DRAFT, defaults, ctx), { text: defaults, edited: false, stale: false });
  let draftState = editEmailDraft(EMPTY_EMAIL_DRAFT, 'subject', 'Asunto a mano', ctx);
  draftState = editEmailDraft(draftState, 'opening', 'Buenas tardes:', ctx);
  draftState = editEmailDraft(draftState, 'closing', 'Saludos.', ctx);
  const viewed = emailDraftView(draftState, defaults, ctx);
  assert.deepEqual(viewed.text, { subject: 'Asunto a mano', opening: 'Buenas tardes:', closing: 'Saludos.' });
  assert.equal(viewed.edited, true);
  assert.equal(viewed.stale, false);
  assert.ok(quotationEmailBody(viewed.text, summary, []).startsWith('Buenas tardes:'), 'el cuerpo usa lo editado');
  assert.equal(emailDraftView(editEmailDraft(EMPTY_EMAIL_DRAFT, 'subject', defaults.subject, ctx), defaults, ctx).edited, false, 'igual a lo generado no cuenta como editado');
  assert.deepEqual(resetEmailDraft(), EMPTY_EMAIL_DRAFT, 'Restablecer texto vuelve a lo generado');
  assert.deepEqual(emailDraftView(resetEmailDraft(), defaults, ctx).text, defaults);
  // Quedó viejo: cambian el número, el estado o el nombre del cliente después de editar.
  for (const changed of [source('COT-2026-0148'), { ...issued, status: 'issued' as const }, source('COT-2026-0147', { client: { ...base().client, name: 'Otro cliente' } })]) {
    assert.equal(emailDraftView(draftState, quotationEmailText(changed), quotationEmailContext(changed)).stale, true);
  }
  assert.equal(emailDraftView(editEmailDraft(EMPTY_EMAIL_DRAFT, 'subject', 'x', quotationEmailContext(draft)), quotationEmailText(issued), quotationEmailContext(issued)).stale, true, 'borrador sin número → emitida');
  // Máximo del asunto: el mismo para el generador y el campo.
  assert.equal(Array.from(limitSubject('😀'.repeat(SUBJECT_MAX_CHARS + 50))).length, SUBJECT_MAX_CHARS);
  assert.equal(Array.from(editEmailDraft(EMPTY_EMAIL_DRAFT, 'subject', 'a'.repeat(500), ctx).overrides.subject ?? '').length, SUBJECT_MAX_CHARS);
  assert.equal(limitSubject('corto'), 'corto');
  // --- Enlaces externos ----------------------------------------------------------------------------------------------
  assert.equal(isOpenableExternalUrl('https://example.com'), true);
  assert.equal(isOpenableExternalUrl(plain.url), true);
  for (const bad of ['javascript:alert(1)', 'file:///etc/passwd', 'mailto:a@b.com\r\nX: y', '', 42, 'ftp://x']) assert.equal(isOpenableExternalUrl(bad), false, `rechaza ${String(bad)}`);
  const opened: string[] = [];
  assert.equal(await openExternalUrl(plain.url, { electron: { openExternalUrl: async (u: string) => { opened.push(`electron:${u}`); return true; } }, assign: (u) => opened.push(`web:${u}`) }), true);
  assert.equal(await openExternalUrl(plain.url, { electron: { openExternalUrl: async () => false } }), false, 'el puente rechaza: no se da por abierto');
  assert.equal(await openExternalUrl(plain.url, { assign: (u) => opened.push(`web:${u}`) }), true);
  assert.equal(await openExternalUrl('javascript:alert(1)', { assign: (u) => opened.push(`web:${u}`) }), false);
  assert.deepEqual(opened, [`electron:${plain.url}`, `web:${plain.url}`], 'Electron por su puente; web con location; nunca lo no permitido');
  // --- Render -------------------------------------------------------------------------------------------------------
  const { QuotationEmailPreview } = await import('../components/quotations/editor/QuotationEmailPreview');
  const { QuotationPreview } = await import('../components/quotations/editor/QuotationPreview');
  const emailProps = (number: string | null, overrides: Partial<QuotationContent> = {}, extra: Record<string, unknown> = {}) => ({
    quotation: { ...source(number, overrides), signature: null },
    draft: EMPTY_EMAIL_DRAFT,
    onDraftChange: () => {},
    onGoToClientEmail: () => {},
    ...extra,
  });
  const draftHtml = renderToStaticMarkup(React.createElement(QuotationEmailPreview, emailProps(null, { attachments: [attachment('a1', 'include', 'ficha.pdf'), attachment('a2', 'related', 'plano.png')] })));
  for (const piece of ['>De<', '>Para<', '>Asunto<', 'miguel@example.com', 'Cotización en borrador — M&amp;A Electsun SRL', 'Borrador', 'RD$ 1,156.40', 'Válida hasta', 'Forma de pago', 'Cotizacion-borrador.pdf', 'plano.png', 'Copiar mensaje', 'Copiar asunto', 'Abrir en la aplicación de correo', 'no envía']) {
    assert.ok(draftHtml.includes(piece), `vista de correo (borrador): ${piece}`);
  }
  assert.ok(!draftHtml.includes('ficha.pdf'), 'un adjunto incluido no se lista aparte: va dentro del PDF');
  assert.ok(!draftHtml.includes('Restablecer texto'), 'sin cambios no hay nada que restablecer');
  assert.ok(/<input[^>]*aria-label="Asunto del correo"/.test(draftHtml) && /<textarea[^>]*aria-label="Saludo e introducción"/.test(draftHtml), 'asunto y cuerpo editables');
  // Texto cambiado para este envío: se ve y se ofrece restablecer.
  const edited = renderToStaticMarkup(React.createElement(QuotationEmailPreview, emailProps('COT-2026-0147', {}, { draft: editEmailDraft(EMPTY_EMAIL_DRAFT, 'subject', 'Asunto a mano', ctx) })));
  assert.ok(edited.includes('value="Asunto a mano"') && edited.includes('Restablecer texto'));
  assert.ok(!edited.includes('La cotización cambió'), 'sin cambios en la cotización no hay aviso');
  const staleHtml = renderToStaticMarkup(React.createElement(QuotationEmailPreview, emailProps('COT-2026-0148', {}, { draft: editEmailDraft(EMPTY_EMAIL_DRAFT, 'subject', 'Asunto a mano', ctx) })));
  assert.ok(staleHtml.includes('La cotización cambió') && staleHtml.includes('Restablecer texto'), 'aviso discreto del texto viejo');
  // Claves por id: dos «ficha.pdf» relacionados se dibujan los dos.
  const twinsHtml = renderToStaticMarkup(React.createElement(QuotationEmailPreview, emailProps('COT-2026-0147', { attachments: [attachment('f1', 'related', 'ficha.pdf'), attachment('f2', 'related', 'ficha.pdf')] })));
  assert.equal(twinsHtml.match(/>ficha\.pdf</g)?.length, 2);
  // Sin correo del cliente: aviso discreto y enlace al campo (si se puede editar); bloqueada o LECTOR, solo el aviso.
  const noEmail = renderToStaticMarkup(React.createElement(QuotationEmailPreview, emailProps('COT-2026-0147', { client: { ...base().client, email: '' } })));
  assert.ok(noEmail.includes('Agregar correo del cliente') && /<button[^>]*>[^<]*Agregar correo del cliente/.test(noEmail), 'botón que lleva al campo');
  const noEmailLocked = renderToStaticMarkup(React.createElement(QuotationEmailPreview, emailProps('COT-2026-0147', { client: { ...base().client, email: '' } }, { onGoToClientEmail: undefined })));
  assert.ok(noEmailLocked.includes('Sin correo del cliente') && !noEmailLocked.includes('Agregar correo del cliente'));
  assert.ok(noEmailLocked.includes('Abrir en la aplicación de correo'), 'se puede abrir sin destinatario');
  const badEmail = renderToStaticMarkup(React.createElement(QuotationEmailPreview, emailProps('COT-2026-0147', { client: { ...base().client, email: 'miguel@' } })));
  assert.ok(badEmail.includes('no es válido'), 'correo inválido avisado');
  // Alternativa del logo: con logo, su `alt` es el emisor; sin logo, el nombre del emisor en texto.
  const withLogo = renderToStaticMarkup(React.createElement(QuotationEmailPreview, emailProps('COT-2026-0147', { issuer: { ...base().issuer, logo: 'data:image/png;base64,AAAA' } })));
  assert.ok(withLogo.includes('alt="M&amp;A Electsun SRL"'));
  // Conmutador en la barra de la vista previa: PDF por defecto con paginación; Correo oculta la paginación.
  const sheet = { ...source('COT-2026-0147'), signature: null };
  const pdfMode = renderToStaticMarkup(React.createElement(QuotationPreview, { quotation: sheet }));
  assert.ok(/role="tablist"[^>]*aria-label="Formato de la vista previa"/.test(pdfMode), 'conmutador con role=tablist');
  assert.ok(/role="tab"[^>]*aria-selected="true"[^>]*>.*?PDF/.test(pdfMode) && /role="tab"[^>]*aria-selected="false"[^>]*>.*?Correo/.test(pdfMode));
  assert.ok(pdfMode.includes('aria-label="Página 1 de 1"') && pdfMode.includes('>1 página<') && pdfMode.includes('data-quotation-page="1"') && pdfMode.includes('Descargar PDF'));
  const mailMode = renderToStaticMarkup(React.createElement(QuotationPreview, { quotation: sheet, initialView: 'email' }));
  assert.ok(/role="tab"[^>]*aria-selected="true"[^>]*>.*?Correo/.test(mailMode));
  assert.ok(!mailMode.includes('qe-page-count') && !mailMode.includes('data-quotation-page'), 'sin indicador de páginas ni hoja en modo Correo');
  assert.ok(mailMode.includes('Descargar PDF'), 'el PDF se descarga a mano para adjuntarlo');
  assert.ok(mailMode.includes('Cotización COT-2026-0147 — M&amp;A Electsun SRL'));
  const describedRefs = (html: string) => [...html.matchAll(/aria-(?:describedby|controls|labelledby)="([^"]+)"/g)].flatMap((m) => m[1].split(' '));
  for (const html of [pdfMode, mailMode]) for (const ref of describedRefs(html)) assert.ok(html.includes(`id="${ref}"`), `referencia ARIA sin destino: ${ref}`);
  // En el editor: emitida y LECTOR ven el conmutador; mirar nunca escribe en el store.
  const { useSimulationStore } = await import('../store/useSimulationStore');
  const { QuotationEditorView } = await import('../components/quotations/editor/QuotationEditorView');
  const record = (extra: Partial<QuotationRecord> = {}): QuotationRecord => ({
    ...base(), id: 'q-1', number: 'COT-2026-0147', version: 0, baseVersion: 0, createdById: '', createdBy: 'Local', createdAt: '2026-11-23T00:00:00.000Z', updatedAt: '2026-11-23T00:00:00.000Z', ...extra,
  });
  const reader = { id: 'u-r', name: 'Lucía', email: 'l@example.invalid', role: 'LECTOR', organizationId: 'org-a' };
  for (const [label, quotation, user] of [['emitida', record({ status: 'issued' }), null], ['LECTOR', record(), reader]] as const) {
    useSimulationStore.setState({
      quotations: [quotation], quotationChanges: {}, activeQuotationId: quotation.id, activeView: 'quotation-editor', sidebarTheme: 'dark',
      syncSettings: { ...useSimulationStore.getState().syncSettings, currentUser: user as never, authToken: user ? 'synthetic' : null, autoSyncEnabled: false },
    });
    Object.assign(useSimulationStore.getInitialState(), useSimulationStore.getState());
    const before = useSimulationStore.getState();
    const html = renderToStaticMarkup(React.createElement(QuotationEditorView));
    assert.ok(html.includes('aria-label="Formato de la vista previa"') && html.includes('>Correo<'), `${label}: conmutador visible`);
    const mailHtml = renderToStaticMarkup(React.createElement(QuotationEditorView, { initialPreview: 'email' }));
    assert.ok(mailHtml.includes('Vista previa del correo') && mailHtml.includes('Copiar mensaje') && !mailHtml.includes('data-quotation-page'), `${label}: vista Correo dentro del editor`);
    assert.ok(!mailHtml.includes('Agregar correo del cliente'), `${label}: sin enlace al campo en solo lectura`);
    const after = useSimulationStore.getState();
    assert.equal(after.quotations, before.quotations, `${label}: mirar no escribe cotizaciones`);
    assert.equal(after.quotationChanges, before.quotationChanges, `${label}: mirar no encola cambios`);
  }
  // Lectura y solo lectura en la vista de correo: copiar y abrir siguen disponibles.
  const readerMail = renderToStaticMarkup(React.createElement(QuotationEmailPreview, emailProps('COT-2026-0147', { status: 'issued' }, { onGoToClientEmail: undefined })));
  assert.ok(readerMail.includes('Copiar mensaje') && readerMail.includes('Abrir en la aplicación de correo') && !/<button[^>]*disabled=""[^>]*>[^<]*Copiar/.test(readerMail));
});

// «Nueva cotización» nace con el emisor del membrete que usarían las propuestas nuevas, y el nombre del PDF.
await section('QuotationIssuerAndExport', async () => {
  const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
  const company = (extra: Partial<CompanyProfile>): CompanyProfile => ({
    id: 'comp-a', name: 'M&A Electsun SRL', rncOrId: '1-32-04088-2', phone: '809-378-6590', email: 'info@electsun.com.do', address: 'Plaza Toledo, Local 307',
    website: 'electsun.com.do', logoBase64: PNG, isDefault: true, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', ...extra,
  });
  const store = useSimulationStore;
  const local = { ...store.getState().syncSettings, currentUser: null, authToken: null, autoSyncEnabled: false };
  const created = (overrides = {}) => {
    const result = createAndOpenQuotation(overrides);
    assert.ok(result.ok, result.ok ? '' : result.error);
    return store.getState().quotations.find((q) => q.id === (result as { id: string }).id)!;
  };
  // El membrete activo (el de las propuestas nuevas) se copia al emisor; el logo, tal cual.
  store.setState({ syncSettings: local, companies: [company({ id: 'comp-b', name: 'Otra SRL', isDefault: false }), company({})], activeCompanyId: 'comp-a', quotations: [], quotationChanges: {} });
  const first = created();
  assert.deepEqual(first.issuer, { name: 'M&A Electsun SRL', taxId: '1-32-04088-2', address: 'Plaza Toledo, Local 307', phone: '809-378-6590', email: 'info@electsun.com.do', website: 'electsun.com.do', logo: PNG });
  assert.equal(store.getState().activeView, 'quotation-editor');
  // Una referencia del servidor se copia tal cual.
  const ref = `asset:sha256:${'b'.repeat(64)}`;
  store.setState({ companies: [company({ logoBase64: ref })] });
  assert.equal(created().issuer.logo, ref);
  // Un emisor pasado explícitamente gana.
  const explicit = created({ issuer: { name: 'Manual', taxId: '', address: '', phone: '', email: '', website: '', logo: '' } });
  assert.equal(explicit.issuer.name, 'Manual');
  // Sin membrete: la marca de fábrica de Electsun (src/features/brand/electsunBrand.ts), nunca datos inventados ni «Mi empresa».
  store.setState({ companies: [], activeCompanyId: 'missing' });
  assert.deepEqual({ ...created().issuer, logo: created().issuer.logo === ELECTSUN_LOGO_COLOR_BASE64 },
    { name: 'Electsun S.R.L.', taxId: '', address: ELECTSUN_BUILT_IN_BRAND.address, phone: '+1 (809) 378-6590', email: 'info@electsun.com.do', website: 'electsun.net', logo: true });
  // Un logo que la cotización no admite (p. ej. SVG) no impide crearla: el borrador nace sin logo.
  store.setState({ companies: [company({ logoBase64: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' })], activeCompanyId: 'comp-a' });
  const svg = created();
  assert.equal(svg.issuer.logo, '');
  assert.equal(svg.issuer.name, 'M&A Electsun SRL');
  // El RNC ficticio de los ejemplos antiguos no se copia; los campos ausentes quedan vacíos.
  assert.equal(issuerFromCompany(company({ rncOrId: '1-31-12345-6' })).taxId, '');
  assert.deepEqual(issuerFromCompany(company({ website: undefined, logoBase64: undefined })), { name: 'M&A Electsun SRL', taxId: '1-32-04088-2', address: 'Plaza Toledo, Local 307', phone: '809-378-6590', email: 'info@electsun.com.do', website: '', logo: '' });
  assert.deepEqual(issuerFromCompany(undefined), { name: '', taxId: '', address: '', phone: '', email: '', website: '', logo: '' });
  // Nombre del archivo PDF.
  assert.equal(quotationPdfFileName('COT-2026-0147'), 'COT-2026-0147.pdf');
  assert.equal(quotationPdfFileName(null), 'Cotizacion-borrador.pdf');
  assert.equal(quotationPdfFileName('  '), 'Cotizacion-borrador.pdf');
  assert.equal(quotationPdfFileName('COT/2026:01*47?'), 'COT-2026-01-47.pdf');
  assert.equal(quotationPdfFileName('../../etc'), 'etc.pdf');
});

await section('QuotationNavigation', async () => {
  const store = useSimulationStore;
  // Abrir una cotización lleva al editor con esa cotización; cerrarlo vuelve al catálogo.
  store.getState().setActiveView('quotations-hub');
  store.getState().openQuotation('q-1');
  assert.equal(store.getState().activeView, 'quotation-editor');
  assert.equal(store.getState().activeQuotationId, 'q-1');
  store.getState().closeQuotation();
  assert.equal(store.getState().activeView, 'quotations-hub');
  assert.equal(store.getState().activeQuotationId, null);
  // «Nueva cotización» crea un borrador y lo abre.
  const before = store.getState().quotations.length;
  const created = createAndOpenQuotation({ projectLabel: 'Alimentación de planta' });
  assert.equal(created.ok, true);
  assert.equal(store.getState().quotations.length, before + 1);
  if (created.ok) {
    assert.equal(store.getState().activeQuotationId, created.id);
    assert.equal(store.getState().activeView, 'quotation-editor');
    const quotation = store.getState().quotations.find((q) => q.id === created.id);
    assert.equal(quotation?.status, 'draft');
    assert.equal(quotation?.projectLabel, 'Alimentación de planta');
  }
  // Reabrir la app: `activeView` se guarda y `activeQuotationId` no, así que el editor sin cotización vuelve al catálogo.
  {
    store.getState().openQuotation('q-persisted');
    const saved = JSON.parse(JSON.stringify(serializeSimulationStore(store.getState()))) as SimulationStore;
    assert.equal(saved.activeView, 'quotation-editor');
    assert.equal('activeQuotationId' in saved, false);
    hydrateSimulationStore(saved);
    assert.equal(saved.activeView, 'quotations-hub');
    const hub = JSON.parse(JSON.stringify({ ...serializeSimulationStore(store.getState()), activeView: 'clients-hub' })) as SimulationStore;
    hydrateSimulationStore(hub);
    assert.equal(hub.activeView, 'clients-hub', 'otras vistas se conservan');
  }
  // Gestor de plantillas, firmas y sellos: desde el catálogo vuelve al catálogo; desde el editor, a la cotización abierta.
  store.setState({ activeQuotationId: null });
  store.getState().setActiveView('quotations-hub');
  store.getState().openQuotationLibrary('signatures');
  assert.equal(store.getState().activeView, 'quotation-library');
  assert.equal(store.getState().quotationLibrarySection, 'signatures');
  store.getState().openQuotationLibrary();
  assert.equal(store.getState().quotationLibrarySection, 'signatures', 'sin sección, recuerda la última');
  store.getState().closeQuotationLibrary();
  assert.equal(store.getState().activeView, 'quotations-hub');
  const opened = createAndOpenQuotation();
  assert.ok(opened.ok);
  store.getState().openQuotationLibrary('templates');
  store.getState().closeQuotationLibrary();
  assert.equal(store.getState().activeView, 'quotation-editor', 'vuelve a la cotización abierta');
  {
    const { isQuotationsView } = await import('../features/application/quotationsFeature');
    assert.ok(isQuotationsView('quotation-library'), 'apagar la función también saca del gestor');
  }
});

// Propuesta enlazada en el editor de cotización (docs/QUOTATION_EDITOR.md#visor-de-la-propuesta y
// docs/QUOTATION_FROM_PROPOSAL.md#documentos-de-la-propuesta-enlazada): enlazar trae los documentos agrupados, actualizar
// sin duplicar ni reactivar quitados, quitar el enlace conservando o quitando, incluir/relacionado/quitar, documento sin
// bytes no incluible, bloqueada y LECTOR, el visor de solo lectura no escribe nada ni cambia la propuesta activa, y
// «Volver a COT-…» desde la propuesta.
await section('QuotationLinkedProposal', async () => {
  registerHooks({ load: (url, context, next) => (url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context)) });
  const { useSimulationStore } = await import('../store/useSimulationStore');
  const { BENCHMARK_PROJECT } = await import('../engine/referenceCase');
  const { ALL_CONVERSION_BLOCKS } = await import('../features/quotations/proposalSource');
  const { createQuotationFromProposal } = await import('../features/quotations/proposalConversion');
  const { quotationEditorActions } = await import('../features/quotations/editorActions');
  const { proposalDocumentAttachments, attachmentAvailability, UNAVAILABLE_ATTACHMENT_REASON } = await import('../features/quotations/proposalDocuments');
  const {
    linkSourceProposal, mergeSourceDocuments, moveAttachmentAmong, pendingSourceDocuments, removeSourceDocument, sourceDocuments, unlinkSourceProposal, updateAttachment,
  } = await import('../domain/quotationEdit');
  const { QuotationEditorView } = await import('../components/quotations/editor/QuotationEditorView');
  const { AttachmentsTab } = await import('../components/quotations/editor/AttachmentsTab');
  const { UnlinkSourcePrompt, linkedDocumentsNotice } = await import('../components/quotations/editor/ContentSections');
  const { ReturnToQuotationPill, returnPillLabel } = await import('../components/quotations/linked/ReturnToQuotationPill');
  const { ProposalViewerDocument } = await import('../components/quotations/editor/ProposalViewerDocument');
  const { calculateProjectFinancialSummary } = await import('../engine/financeEngine');
  const store = useSimulationStore;
  const initial = { ...store.getState() };
  const annex = (id: string, extra: Partial<AttachedPDFDocument> = {}): AttachedPDFDocument => ({
    id, fileName: `${id}.pdf`, fileSize: 2048, pageCount: 2, title: `Anexo ${id}`, uploadedAt: '2026-11-01T10:00:00.000Z', enabled: true, addToTableOfContents: true,
    assetId: `asset:sha256:${id.padEnd(64, '0').slice(0, 64)}`, ...extra,
  });
  const proposal = (id: string, annexes: AttachedPDFDocument[], patch: (p: ProjectSimulation) => void = () => undefined): ProjectSimulation => {
    const p = structuredClone(BENCHMARK_PROJECT);
    p.id = id;
    p.client.name = id === 'p-1' ? 'Centro Médico Hispánico' : `Propuesta ${id}`;
    p.customization = { ...(p.customization ?? {}), attachedPdfs: annexes };
    patch(p);
    return p;
  };
  const p1Annexes = [
    annex('plano'),
    annex('ficha-panel', { origin: 'catalog', catalogItemId: 'eq-panel', assetId: 'equipment-asset-panel' }),
    annex('solo-local', { assetId: undefined }),
    annex('apagado', { enabled: false }),
  ];
  const reader = { id: 'u-r', name: 'Lucía', email: 'l@example.invalid', role: 'LECTOR', organizationId: 'org-a' };
  const editor = { id: 'u-e', name: 'Pedro', email: 'p@example.invalid', role: 'EDITOR', organizationId: 'org-a' };
  const reset = (extra: Record<string, unknown> = {}) => {
    store.setState({
      projects: [proposal('p-1', p1Annexes), proposal('p-3', [annex('otro')])],
      clients: [], folders: [],
      quotations: [], quotationChanges: {}, quotationDeletionQueue: [], quotationNumberCounters: {},
      activeView: 'project-hub', activeProjectId: 'p-3', activeQuotationId: null, sidebarTheme: 'light',
      quotationReturn: null, quotationEditorEntry: null,
      localFeatureSettings: { ...DEFAULT_FEATURE_SETTINGS },
      syncSettings: { ...initial.syncSettings, currentUser: null, authToken: null, autoSyncEnabled: false },
      ...extra,
    });
    Object.assign(store.getInitialState(), store.getState());
  };
  const render = (element: React.ReactElement) => { Object.assign(store.getInitialState(), store.getState()); return renderToStaticMarkup(element); };
  const quotationById = (id: string) => store.getState().quotations.find((q) => q.id === id)!;
  const projectSnapshot = (id: string) => JSON.stringify(store.getState().projects.find((p) => p.id === id));
  /** Estado serializable del store (sin funciones), para comparar antes y después de mirar. */
  const stateSnapshot = () => JSON.stringify(store.getState(), (_key, value) => (typeof value === 'function' ? undefined : value));
  // --- (1) Conversión de los documentos: la regla de F7, como «Archivo aparte en el correo» y con su propuesta --------------------
  {
    const project = proposal('p-1', p1Annexes);
    const before = JSON.stringify(project);
    const { attachments, omitted } = proposalDocumentAttachments(project);
    assert.deepEqual(attachments.map((a) => a.id), ['plano', 'ficha-panel'], 'solo los activos con referencia reutilizable');
    assert.ok(attachments.every((a) => a.mode === 'related' && a.sourceProjectId === 'p-1'));
    assert.deepEqual(attachments.map((a) => a.origin), ['proposal', 'catalog']);
    assert.equal(attachments[1].catalogItemId, 'eq-panel');
    assert.deepEqual(omitted.map((o) => o.id), ['solo-local'], 'el anexo solo local se omite con su motivo');
    assert.equal(JSON.stringify(project), before, 'la propuesta no cambia');
  }
  const docsOf = (project: ProjectSimulation) => proposalDocumentAttachments(project).attachments;
  const base = (): QuotationContent => ({ ...emptyQuotationContent('2026-11-27'), attachments: [] });
  const manual: QuotationAttachment = { id: 'attachment-1', fileName: 'foto.png', fileSize: 10, pageCount: 1, title: 'Foto', uploadedAt: '2026-11-02T00:00:00.000Z', mode: 'include', origin: 'manual', assetId: 'asset:sha256:'.padEnd(77, 'f') };
  // --- (2) Enlazar trae los documentos agrupados; sin duplicar una ficha ya añadida desde el catálogo -----------------
  {
    const project = proposal('p-1', p1Annexes);
    const catalogCopy: QuotationAttachment = { id: 'att-catalog-equipment-asset-panel', fileName: 'ficha.pdf', fileSize: 0, pageCount: 0, title: 'Ficha', uploadedAt: '2026-11-02T00:00:00.000Z', mode: 'include', origin: 'catalog', assetId: 'equipment-asset-panel', catalogItemId: 'eq-panel' };
    const linked = linkSourceProposal({ ...base(), attachments: [manual, catalogCopy] }, 'p-1', docsOf(project));
    assert.equal(linked.content.sourceProjectId, 'p-1');
    assert.equal(linked.added, 1, 'la ficha que ya estaba (mismo archivo) no se duplica');
    assert.deepEqual(sourceDocuments(linked.content).map((a) => a.id), ['plano']);
    assert.deepEqual(linked.content.attachments.map((a) => a.id), ['attachment-1', 'att-catalog-equipment-asset-panel', 'plano']);
    assert.equal(validateQuotationContent(linked.content).ok, true);
    // Máximo de adjuntos: entran los que caben y se dice cuántos no.
    const crowded = { ...base(), attachments: Array.from({ length: QUOTATION_LIMITS.maxAttachments - 1 }, (_, i) => ({ ...manual, id: `m-${i}`, assetId: undefined })) };
    const full = linkSourceProposal(crowded, 'p-1', docsOf(project));
    assert.deepEqual([full.added, full.overflow], [1, 1]);
    assert.equal(full.content.attachments.length, QUOTATION_LIMITS.maxAttachments);
  }
  // --- (3) Actualizar sin duplicar ni reactivar los quitados; el grupo se ordena aparte -------------------------------
  {
    const project = proposal('p-1', p1Annexes);
    let content = linkSourceProposal({ ...base(), attachments: [manual] }, 'p-1', docsOf(project)).content;
    assert.deepEqual(sourceDocuments(content).map((a) => a.id), ['plano', 'ficha-panel']);
    content = removeSourceDocument(content, 'plano');
    assert.deepEqual(content.dismissedSourceDocuments, ['plano'], 'el quitado se recuerda');
    assert.deepEqual(removeSourceDocument(content, 'attachment-1').dismissedSourceDocuments, ['plano'], 'quitar uno propio no se recuerda');
    const withNew = proposal('p-1', [...p1Annexes, annex('memoria')]);
    assert.deepEqual(pendingSourceDocuments(content, docsOf(withNew)).map((a) => a.id), ['memoria'], 'solo el nuevo: ni duplicados ni el quitado');
    const refreshed = mergeSourceDocuments(content, docsOf(withNew));
    assert.equal(refreshed.added, 1);
    assert.deepEqual(sourceDocuments(refreshed.content).map((a) => a.id), ['ficha-panel', 'memoria']);
    assert.equal(mergeSourceDocuments(refreshed.content, docsOf(withNew)).content, refreshed.content, 'actualizar dos veces no cambia nada');
    // Mover dentro del grupo salta los otros adjuntos.
    const moved = moveAttachmentAmong(refreshed.content, 'memoria', -1, ['ficha-panel', 'memoria']);
    assert.deepEqual(moved.attachments.map((a) => a.id), ['attachment-1', 'memoria', 'ficha-panel']);
    assert.equal(moveAttachmentAmong(moved, 'attachment-1', 1, ['attachment-1']), moved, 'el único de su grupo no se mueve');
    // Incluir / relacionado.
    assert.equal(updateAttachment(refreshed.content, 'memoria', { mode: 'include' }).attachments.find((a) => a.id === 'memoria')!.mode, 'include');
    const validated = validateQuotationContent(refreshed.content);
    assert.ok(validated.ok && validated.value.dismissedSourceDocuments?.[0] === 'plano', 'los quitados viajan en el contenido validado');
  }
  // --- (4) Quitar el enlace: conservar o quitar los documentos; los quitados se olvidan ------------------------------
  {
    const project = proposal('p-1', p1Annexes);
    const content = removeSourceDocument(linkSourceProposal({ ...base(), attachments: [manual] }, 'p-1', docsOf(project)).content, 'plano');
    const kept = unlinkSourceProposal(content, true);
    assert.equal(kept.sourceProjectId, undefined);
    assert.equal(kept.dismissedSourceDocuments, undefined);
    assert.deepEqual(kept.attachments.map((a) => a.id), ['attachment-1', 'ficha-panel'], 'conservados como adjuntos normales');
    assert.equal(sourceDocuments(kept).length, 0, 'sin enlace ya no hay grupo');
    const removed = unlinkSourceProposal(content, false);
    assert.deepEqual(removed.attachments.map((a) => a.id), ['attachment-1'], 'quitados: solo quedan los propios');
    // Volver a enlazar la misma propuesta trae otra vez el que se había quitado (los quitados se olvidaron) sin duplicar.
    const relinked = linkSourceProposal(kept, 'p-1', docsOf(project));
    assert.deepEqual(relinked.content.attachments.map((a) => a.id), ['attachment-1', 'ficha-panel', 'plano']);
  }
  // --- (5) Contrato: `dismissedSourceDocuments` opcional y acotado ----------------------------------------------------
  {
    const ok = validateQuotationContent({ ...base(), sourceProjectId: 'p-1', dismissedSourceDocuments: ['a', 'b'] });
    assert.ok(ok.ok && ok.value.dismissedSourceDocuments!.join() === 'a,b');
    const orphan = validateQuotationContent({ ...base(), dismissedSourceDocuments: ['a'] });
    assert.ok(orphan.ok && orphan.value.dismissedSourceDocuments === undefined, 'sin propuesta de origen no se guarda');
    const legacy = validateQuotationContent({ ...base(), sourceProjectId: 'p-1' });
    assert.ok(legacy.ok && !('dismissedSourceDocuments' in legacy.value), 'lo guardado sin el campo sigue igual');
    assert.equal(validateQuotationContent({ ...base(), sourceProjectId: 'p-1', dismissedSourceDocuments: ['a', 'a'] }).ok, false);
    assert.equal(validateQuotationContent({ ...base(), sourceProjectId: 'p-1', dismissedSourceDocuments: 'a' }).ok, false);
    const many = Array.from({ length: QUOTATION_LIMITS.maxDismissedSourceDocuments + 1 }, (_, i) => `d-${i}`);
    assert.equal(validateQuotationContent({ ...base(), sourceProjectId: 'p-1', dismissedSourceDocuments: many }).ok, false);
    // Se recuerdan como mucho los más recientes.
    let content: QuotationContent = { ...base(), sourceProjectId: 'p-1', dismissedSourceDocuments: many.slice(0, QUOTATION_LIMITS.maxDismissedSourceDocuments) };
    content = { ...content, attachments: [{ ...manual, id: 'nuevo', sourceProjectId: 'p-1', origin: 'proposal' }] };
    const trimmed = removeSourceDocument(content, 'nuevo').dismissedSourceDocuments!;
    assert.equal(trimmed.length, QUOTATION_LIMITS.maxDismissedSourceDocuments);
    assert.equal(trimmed.at(-1), 'nuevo');
  }
  // --- (6) Disponibilidad de los bytes: sin sesión ni copia local no se puede incluir ---------------------------------
  assert.deepEqual(attachmentAvailability({ assetId: 'asset:sha256:x' }, { online: true, local: false }), { includable: true });
  assert.deepEqual(attachmentAvailability({ assetId: 'asset:sha256:x' }, { online: false, local: true }), { includable: true });
  assert.deepEqual(attachmentAvailability({ assetId: 'asset:sha256:x' }, { online: false, local: false }), { includable: false, reason: UNAVAILABLE_ATTACHMENT_REASON });
  assert.equal(attachmentAvailability({}, { online: true, local: false }).includable, false, 'sin referencia ni copia local, tampoco con sesión');
  // --- (7) Con el store real: enlazar, actualizar, quitar y desenlazar; la propuesta nunca cambia ----------------------
  reset();
  {
    const created = store.getState().createQuotationRecord({ ...base() });
    assert.ok(created.ok);
    const id = created.ok ? created.quotation.id : '';
    const actions = quotationEditorActions(store.getState, id);
    const before = projectSnapshot('p-1');
    const linked = actions.linkProposal('p-1');
    assert.deepEqual(linked, { error: null, added: 2, overflow: 0 });
    assert.equal(projectSnapshot('p-1'), before, 'enlazar no modifica la propuesta');
    assert.equal(linkedDocumentsNotice(linked.added, linked.overflow), 'Se agregaron 2 documentos de la propuesta en Adjuntos, como «Archivo aparte en el correo».');
    assert.equal(linkedDocumentsNotice(0, 0), null);
    assert.deepEqual(sourceDocuments(quotationById(id)).map((a) => a.id), ['plano', 'ficha-panel']);
    assert.equal(actions.removeProposalDocument('plano'), null);
    assert.deepEqual(quotationById(id).dismissedSourceDocuments, ['plano']);
    assert.deepEqual(actions.refreshProposalDocuments(), { error: null, added: 0, overflow: 0 }, 'el quitado no vuelve');
    store.setState({ projects: store.getState().projects.map((p) => (p.id === 'p-1' ? proposal('p-1', [...p1Annexes, annex('memoria')]) : p)) });
    const beforeRefresh = projectSnapshot('p-1');
    assert.deepEqual(actions.refreshProposalDocuments(), { error: null, added: 1, overflow: 0 });
    assert.deepEqual(sourceDocuments(quotationById(id)).map((a) => a.id), ['ficha-panel', 'memoria']);
    assert.equal(projectSnapshot('p-1'), beforeRefresh, 'actualizar no modifica la propuesta');
    assert.equal(actions.unlinkProposal(true), null);
    assert.deepEqual(quotationById(id).attachments.map((a) => a.id), ['ficha-panel', 'memoria']);
    assert.equal(quotationById(id).sourceProjectId, undefined);
    assert.equal(quotationById(id).dismissedSourceDocuments, undefined);
    actions.linkProposal('p-1');
    assert.equal(actions.unlinkProposal(false), null);
    assert.deepEqual(quotationById(id).attachments, [], 'quitar el enlace con «Quitarlos» deja la lista sin los de la propuesta');
    // Bloqueada: el store rechaza traer documentos y no cambia nada.
    actions.linkProposal('p-1');
    store.setState({ quotations: store.getState().quotations.map((q) => (q.id === id ? { ...q, status: 'issued' as const } : q)) });
    const locked = JSON.stringify(quotationById(id));
    store.setState({ projects: store.getState().projects.map((p) => (p.id === 'p-1' ? proposal('p-1', [...p1Annexes, annex('memoria'), annex('anexo-nuevo')]) : p)) });
    assert.ok(actions.refreshProposalDocuments().error, 'bloqueada: el store rechaza «Actualizar»');
    assert.equal(JSON.stringify(quotationById(id)), locked);
    assert.ok(actions.removeProposalDocument('ficha-panel'), 'bloqueada: el store rechaza quitar');
    assert.equal(JSON.stringify(quotationById(id)), locked);
    assert.ok(actions.unlinkProposal(false), 'bloqueada: el store rechaza quitar el enlace');
    assert.equal(JSON.stringify(quotationById(id)), locked);
  }
  // --- (8) Crear desde la propuesta: sus documentos aparecen en el grupo «De la propuesta …» --------------------------
  reset();
  {
    const before = projectSnapshot('p-1');
    const created = createQuotationFromProposal('p-1', ALL_CONVERSION_BLOCKS);
    assert.ok(created.ok);
    assert.equal(projectSnapshot('p-1'), before);
    const id = created.ok ? created.id : '';
    const html = render(React.createElement(QuotationEditorView, { initialTab: 'attachments' }));
    assert.match(html, /De la propuesta (?:<!-- -->)?Centro Médico Hispánico/);
    assert.match(html, />2 aparte</);
    assert.match(html, /Otros documentos/);
    assert.match(html, /aria-label="Quitar documento de la propuesta 1"/);
    assert.match(html, /1 anexo de la propuesta no se puede enlazar/, 'el anexo solo local se dice con discreción');
    assert.doesNotMatch(html, /Actualizar desde la propuesta \(/, 'nada pendiente: sin contador');
    assert.match(html, /disabled=""[^>]*><svg[^>]*lucide-refresh-cw[^]*?Actualizar desde la propuesta/, 'sin pendientes el botón queda desactivado');
    // Sin sesión y sin copia local: «Dentro del PDF» desactivado con ⓘ; nunca rompe.
    assert.match(html, /<button type="button" class="qe-destination" aria-pressed="false" disabled=""[^>]*><span[^>]*>(?:<svg[^]*?<\/svg>)?<\/span>Dentro del PDF<\/button>/);
    assert.match(html, /Por qué no se puede incluir el documento de la propuesta 1/);
    // Con sesión: se puede incluir.
    store.setState({ syncSettings: { ...store.getState().syncSettings, currentUser: editor as never, authToken: 'tok' } });
    const online = render(React.createElement(QuotationEditorView, { initialTab: 'attachments' }));
    assert.doesNotMatch(online, /Por qué no se puede incluir/);
    assert.match(online, /<button type="button" class="qe-destination" aria-pressed="false"(?! disabled)[^>]*><span[^>]*>(?:<svg[^]*?<\/svg>)?<\/span>Dentro del PDF<\/button>/);
    // LECTOR: el grupo se ve, no se edita.
    store.setState({ syncSettings: { ...store.getState().syncSettings, currentUser: reader as never } });
    const readOnly = render(React.createElement(QuotationEditorView, { initialTab: 'attachments' }));
    assert.match(readOnly, /De la propuesta/);
    assert.doesNotMatch(readOnly, /Actualizar desde la propuesta|Quitar documento de la propuesta/);
    assert.doesNotMatch(readOnly, /class="qe-destination" aria-pressed="(?:true|false)"(?! disabled="")/, 'todos los destinos desactivados');
    store.setState({ syncSettings: { ...store.getState().syncSettings, currentUser: null, authToken: null } });
    // Bloqueada (emitida): igual que LECTOR.
    store.setState({ quotations: store.getState().quotations.map((q) => (q.id === id ? { ...q, status: 'issued' as const } : q)) });
    const issued = render(React.createElement(QuotationEditorView, { initialTab: 'attachments' }));
    assert.match(issued, /De la propuesta/);
    assert.doesNotMatch(issued, /Actualizar desde la propuesta|Quitar documento de la propuesta/);
  }
  // --- (9) AttachmentsTab suelta: nuevo pendiente, ya incluido sin bytes, y el aviso del quitar enlace ---------------
  {
    const content: QuotationContent = {
      ...base(), sourceProjectId: 'p-1',
      attachments: [manual, { ...manual, id: 'plano', origin: 'proposal', mode: 'include', sourceProjectId: 'p-1', assetId: 'asset:sha256:'.padEnd(77, 'a') }],
    };
    const group = { name: 'Centro Médico', available: true, pending: 2, omitted: 0, refresh: () => ({ error: null, added: 0, overflow: 0 }), remove: () => null };
    const html = renderToStaticMarkup(React.createElement(AttachmentsTab, { quotationId: 'q', content, readOnly: false, edit: () => null, catalog: [], sourceGroup: group }));
    assert.match(html, /Actualizar desde la propuesta<!-- --> \(2\)|Actualizar desde la propuesta \(2\)/);
    assert.match(html, /<button type="button" class="qe-destination" aria-pressed="true"(?! disabled)[^>]*><span[^>]*>(?:<svg[^]*?<\/svg>)?<\/span>Dentro del PDF<\/button>/, 'ya incluido: se puede desmarcar');
    assert.match(html, /si no llega al exportar, el PDF sale sin él|Si no llega al exportar, el PDF sale sin él/);
    assert.match(html, /aria-label="Quitar adjunto 1"/, 'los propios conservan su numeración');
    const prompt = renderToStaticMarkup(React.createElement(UnlinkSourcePrompt, { count: 2, onAnswer: () => undefined }));
    for (const text of ['La cotización tiene 2 documentos de esta propuesta.', 'Conservar documentos', 'Quitarlos', 'Cancelar']) assert.ok(prompt.includes(text), text);
  }
  // --- (10) Visor de solo lectura: abrirlo no escribe nada ni cambia la propuesta activa ------------------------------
  reset();
  {
    const created = createQuotationFromProposal('p-1', ALL_CONVERSION_BLOCKS);
    assert.ok(created.ok);
    // La propuesta activa es otra (p-3) y la vista es el editor.
    store.setState({ activeProjectId: 'p-3', activeView: 'quotation-editor' });
    Object.assign(store.getInitialState(), store.getState());
    const before = stateSnapshot();
    let writes = 0;
    const unsubscribe = store.subscribe(() => { writes++; });
    const htmlFor: Record<string, string> = {};
    for (const tab of ['summary', 'document', 'parameters', 'costs'] as const) htmlFor[tab] = renderToStaticMarkup(React.createElement(QuotationEditorView, { initialViewer: tab }));
    // «Documento» se carga en diferido (las páginas pesan): el editor muestra un aviso breve y el módulo dibuja las páginas.
    const viewed = store.getState().projects.find((p) => p.id === 'p-1')!;
    const pagesHtml = renderToStaticMarkup(React.createElement(ProposalViewerDocument, { project: viewed, summary: calculateProjectFinancialSummary(viewed) }));
    unsubscribe();
    assert.equal(writes, 0, 'pintar el visor no llama a ningún escritor del store');
    assert.equal(stateSnapshot(), before, 'el store queda idéntico (propuestas, cotizaciones, cambios y sincronización)');
    assert.equal(store.getState().activeProjectId, 'p-3', 'la propuesta activa no cambia');
    for (const html of Object.values(htmlFor)) {
      for (const text of ['Propuesta de origen · solo lectura', 'Centro Médico Hispánico', 'Resumen', 'Documento', 'Parámetros', 'Costos', 'Abrir propuesta', 'Cerrar el visor de la propuesta']) assert.ok(html.includes(text), text);
      assert.match(html, /class="qe-body"[^>]*data-viewer=""/);
      assert.match(html, /role="separator"/, 'panel redimensionable');
      assert.match(html, /class="qe-preview" hidden=""/, 'el visor sustituye a la vista previa');
      assert.match(html, /aria-pressed="true"[^>]*>.*?Propuesta<\/button>/, 'en pantallas estrechas, el selector muestra «Propuesta»');
    }
    for (const text of ['Potencia instalada', 'Precio de la propuesta', 'Sistema propuesto', 'Producción y consumo', 'Precio y retorno']) assert.ok(htmlFor.summary.includes(text), text);
    assert.match(htmlFor.document, /Cargando el documento…/, 'Documento se carga en diferido');
    assert.match(pagesHtml, /pdf-page/, 'Documento dibuja las páginas del PDF de la propuesta');
    assert.doesNotMatch(pagesHtml, /data-pdf-chrome/, 'sin cromo de edición');
    for (const text of ['Consumo anual', 'Medición neta', 'Modo de precio', 'Tasa de descuento']) assert.ok(htmlFor.parameters.includes(text), text);
    // «Costos»: la misma tabla interna de costos del simulador (matriz de costos), en solo lectura salvo la moneda.
    for (const text of ['Costos proyectos', 'Uso Interno Confidencial', 'Factor Venta', 'Precio Neto', 'Total Neto (Costo Total)', 'Precio kilos costo', 'Métricas de Margen', 'Ganancia Proyectada', 'Precio Unit. USD', 'Precio Total RD', 'ITBIS USD']) assert.ok(htmlFor.costs.includes(text), `costos: ${text}`);
    const viewedSummary = calculateProjectFinancialSummary(viewed);
    assert.ok(viewedSummary.costMatrix.items.length > 0, 'la propuesta de prueba tiene filas en la matriz');
    for (const item of viewedSummary.costMatrix.items) assert.ok(htmlFor.costs.includes(item.name.replace(/&/g, '&amp;')), `fila ${item.name}`);
    assert.ok(htmlFor.costs.includes(viewedSummary.costMatrix.gananciaUSD.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })), 'ganancia de la propuesta vista');
    assert.match(htmlFor.costs, /aria-pressed="true"[^>]*>[^<]*Dual/, 'la moneda empieza en Dual y se marca con aria-pressed');
    assert.match(htmlFor.summary, /aria-selected="true"[^>]*>.*?Resumen/);
    // Sin visor: vista previa normal.
    const closed = renderToStaticMarkup(React.createElement(QuotationEditorView));
    assert.doesNotMatch(closed, /data-viewer|Propuesta de origen · solo lectura/);
    assert.match(closed, /<div class="qe-preview">/);
  }
  // Guarda de código (lista blanca): el visor y todo lo que dibuja no toca el store salvo los selectores de lectura
  // permitidos aquí, no monta la sincronización de anexos ni pasa acciones de edición a las páginas.
  {
    const root = process.cwd();
    const pagesDir = 'src/components/pdf/pages';
    const files = [
      'src/components/quotations/editor/ProposalViewer.tsx', 'src/components/quotations/editor/ProposalViewerDocument.tsx',
      'src/components/pdf/ProposalDocumentPages.tsx', 'src/components/hub/proposalSummaryData.ts', 'src/components/simulator/tabs/CostMatrixTable.tsx', 'src/features/quotations/proposalDocuments.ts',
      ...readdirSync(path.join(root, pagesDir), { recursive: true }).map(String).filter((f) => /\.tsx?$/.test(f)).map((f) => `${pagesDir}/${f}`),
    ];
    // Únicas lecturas del store permitidas (texto exacto).
    const ALLOWED_STORE_READS = [
      'useSimulationStore((s) => documentCompany(s.companies, project))',
    ];
    const offenders: string[] = [];
    for (const file of files) {
      const source = readFileSync(path.join(root, file), 'utf8');
      let rest = source;
      for (const allowed of ALLOWED_STORE_READS) rest = rest.split(allowed).join('');
      if (/\buseSimulationStore\b(?!['"])/.test(rest.replace(/^import .*$/gm, ''))) offenders.push(`${file}: lectura del store fuera de la lista blanca`);
      if (/\b(?:getState|setState)\s*\(/.test(source)) offenders.push(`${file}: getState/setState`);
      if (/\b(?:ProposalAnnexSync|useDocumentLayout)\b/.test(source)) offenders.push(`${file}: monta la sincronización de anexos o el diseño editable`);
    }
    assert.ok(files.length > 10, 'incluye las páginas del documento');
    assert.deepEqual(offenders, []);
    // El visor nunca pasa `editing` a las páginas ni acciones al proveedor de textos.
    const viewerDocument = readFileSync(path.join(root, 'src/components/quotations/editor/ProposalViewerDocument.tsx'), 'utf8');
    assert.doesNotMatch(viewerDocument, /editing\s*[:=]|\bactions=|writable=\{true\}|mode="edit"/);
    assert.match(viewerDocument, /mode="view" writable=\{false\}/);
    // El detector funciona.
    assert.ok(/\buseSimulationStore\b(?!['"])/.test('const x = useSimulationStore((s) => s.projects);'));
    assert.ok(/\b(?:getState|setState)\s*\(/.test('useSimulationStore.getState({})'));
  }
  // --- (11) «Abrir propuesta» y «Volver a COT-…» -----------------------------------------------------------------------
  reset({ syncSettings: { ...initial.syncSettings, currentUser: null, authToken: null, autoSyncEnabled: false } });
  {
    const created = createQuotationFromProposal('p-1', ALL_CONVERSION_BLOCKS);
    assert.ok(created.ok);
    const id = created.ok ? created.id : '';
    const number = quotationById(id).number!;
    assert.ok(number, 'sin cuenta la cotización tiene número local');
    store.getState().openProposalFromQuotation({ quotationId: id, projectId: 'p-1', tab: 'attachments', viewer: 'document' });
    let state = store.getState();
    assert.equal(state.activeView, 'project-hub');
    assert.equal(state.activeProjectId, 'p-1', 'abrir la propuesta completa sí la activa (acción explícita)');
    assert.equal(returnPillLabel(state), `Volver a ${number}`);
    const pill = render(React.createElement(ReturnToQuotationPill));
    assert.match(pill, new RegExp(`Volver a ${number}`));
    assert.match(pill, /Descartar el regreso a la cotización/);
    // También en el simulador y el documento; no en otra propuesta ni en otras vistas.
    for (const view of ['simulator', 'pdf-preview'] as const) assert.ok(returnPillLabel({ ...state, activeView: view }));
    assert.equal(returnPillLabel({ ...state, activeProjectId: 'p-3' }), null);
    assert.equal(returnPillLabel({ ...state, activeView: 'dashboard' }), null);
    // Con la función apagada no se ve.
    store.setState({ localFeatureSettings: { ...DEFAULT_FEATURE_SETTINGS, quotations: false } });
    assert.equal(render(React.createElement(ReturnToQuotationPill)), '');
    store.setState({ localFeatureSettings: { ...DEFAULT_FEATURE_SETTINGS } });
    // Volver: el editor en la misma pestaña y con el visor abierto en el mismo modo.
    state.returnToQuotation();
    state = store.getState();
    assert.equal(state.activeView, 'quotation-editor');
    assert.equal(state.activeQuotationId, id);
    assert.deepEqual(state.quotationEditorEntry, { tab: 'attachments', viewer: 'document' });
    assert.equal(state.quotationReturn, null);
    const back = render(React.createElement(QuotationEditorView));
    assert.match(back, /id="qe-tab-attachments"[^>]*aria-selected="true"/);
    assert.match(back, /id="pv-tab-document"[^>]*aria-selected="true"/);
    // El editor consume el punto de entrada al montarse; ir al gestor de plantillas y volver no reabre el visor.
    store.getState().consumeQuotationEditorEntry();
    assert.equal(store.getState().quotationEditorEntry, null);
    store.setState({ quotationEditorEntry: { tab: 'attachments', viewer: 'document' } });
    store.getState().openQuotationLibrary();
    assert.equal(store.getState().quotationEditorEntry, null, 'el gestor reinicia el punto de entrada');
    store.getState().closeQuotationLibrary();
    assert.equal(store.getState().activeView, 'quotation-editor');
    const fromLibrary = render(React.createElement(QuotationEditorView));
    assert.doesNotMatch(fromLibrary, /Propuesta de origen · solo lectura/, 'volver del gestor no reabre el visor');
    assert.match(fromLibrary, /id="qe-tab-content"[^>]*aria-selected="true"/);
    store.setState({ quotationEditorEntry: { tab: 'attachments', viewer: 'document' } });
    store.getState().closeQuotation();
    assert.equal(store.getState().quotationEditorEntry, null, 'cerrar el editor también lo reinicia');
    store.setState({ activeQuotationId: id, activeView: 'quotation-editor' });
    // Código: el editor la consume en un efecto que solo cambia la vista (no el contenido).
    assert.match(readFileSync(path.join(process.cwd(), 'src/components/quotations/editor/QuotationEditorView.tsx'), 'utf8'), /consumeQuotationEditorEntry\(\)/);
    // Abrir otra cotización por el catálogo reinicia el punto de entrada y olvida el regreso.
    state.openProposalFromQuotation({ quotationId: id, projectId: 'p-1', tab: 'content', viewer: null });
    store.getState().openQuotation(id);
    assert.equal(store.getState().quotationEditorEntry, null);
    assert.equal(store.getState().quotationReturn, null);
    // Descartar sin volver.
    store.getState().openProposalFromQuotation({ quotationId: id, projectId: 'p-1', tab: 'content', viewer: null });
    store.getState().dismissQuotationReturn();
    assert.equal(returnPillLabel(store.getState()), null);
    // Una propuesta que ya no existe no se abre; una cotización borrada no deja volver.
    store.getState().openProposalFromQuotation({ quotationId: id, projectId: 'p-ninguna', tab: 'content', viewer: null });
    assert.equal(store.getState().quotationReturn, null);
    store.setState({ quotationReturn: { quotationId: 'q-borrada', projectId: 'p-1', tab: 'content', viewer: null } });
    const viewBefore = store.getState().activeView;
    store.getState().returnToQuotation();
    assert.equal(store.getState().quotationReturn, null);
    assert.equal(store.getState().activeView, viewBefore, 'sin la cotización no cambia la vista');
  }
});

// Conversión propuesta → cotización desde el store, listas enlazadas (por propuesta y por cliente), propuesta de origen
// en el editor, puntos de entrada y función `quotations` apagada (docs/QUOTATION_FROM_PROPOSAL.md).
await section('QuotationProposalLinks', async () => {
  registerHooks({ load: (url, context, next) => (url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context)) });
  const { useSimulationStore } = await import('../store/useSimulationStore');
  const { BENCHMARK_PROJECT } = await import('../engine/referenceCase');
  const { calculateProjectFinancialSummary } = await import('../engine/financeEngine');
  const { ALL_CONVERSION_BLOCKS } = await import('../features/quotations/proposalSource');
  const { createQuotationFromProposal } = await import('../features/quotations/proposalConversion');
  const { convertibleProposals, quotationsForClient, quotationsFromProposal, selectSourceProject, sourceProposalLink, sourceProposalOptions } = await import('../features/quotations/linkedQuotations');
  const { quotationEditorActions } = await import('../features/quotations/editorActions');
  const { setSourceProject } = await import('../domain/quotationEdit');
  const { ProjectHubView } = await import('../components/hub/ProjectHubView');
  const { ClientDetailPanel } = await import('../components/clients/ClientDetailPanel');
  const { QuotationsHub } = await import('../components/quotations/hub/QuotationsHub');
  const { ConvertProposalDialog, closeFocusTarget, toggleBlockChoice, totalDifferenceText } = await import('../components/quotations/convert/ConvertProposalDialog');
  const { QuotationEditorView } = await import('../components/quotations/editor/QuotationEditorView');
  const store = useSimulationStore;
  const initial = { ...store.getState() };
  const client: ClientRecord = { id: 'cli-1', kind: 'company', name: 'Centro Médico Hispánico', taxId: '', phone: '', email: '', address: '', notes: '', version: 0, baseVersion: 0, createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z' } as unknown as ClientRecord;
  const proposal = (id: string, patch: (p: ProjectSimulation) => void = () => undefined): ProjectSimulation => {
    const p = structuredClone(BENCHMARK_PROJECT);
    p.id = id;
    p.clientId = 'cli-1';
    patch(p);
    return p;
  };
  const p1 = proposal('p-1', (p) => { p.folderId = 'f-com'; p.updatedAt = '2026-11-20T00:00:00Z'; });
  const p2 = proposal('p-2', (p) => { p.isDeleted = true; p.client.name = 'En papelera'; });
  const p3 = proposal('p-3', (p) => { delete p.clientId; p.client.name = 'Agroindustrial del Cibao'; p.updatedAt = '2026-11-25T00:00:00Z'; });
  const p4 = proposal('p-4', (p) => { p.clientId = 'cli-gone'; p.client.name = 'Hotel Brisas del Este'; p.updatedAt = '2026-11-10T00:00:00Z'; });
  const reader = { id: 'u-r', name: 'Lucía', email: 'l@example.invalid', role: 'LECTOR', organizationId: 'org-a' };
  const reset = (extra: Record<string, unknown> = {}) => {
    store.setState({
      projects: [p1, p2, p3, p4].map((p) => structuredClone(p)),
      clients: [client],
      folders: [{ id: 'f-com', name: 'Comercial', createdAt: '2026-01-01T00:00:00.000Z' } as never],
      quotations: [], quotationChanges: {}, quotationDeletionQueue: [], quotationNumberCounters: {},
      activeView: 'project-hub', activeProjectId: 'p-1', activeQuotationId: null, sidebarTheme: 'light',
      localFeatureSettings: { ...DEFAULT_FEATURE_SETTINGS },
      syncSettings: { ...initial.syncSettings, currentUser: null, authToken: null, autoSyncEnabled: false },
      ...extra,
    });
    Object.assign(store.getInitialState(), store.getState());
  };
  const render = (element: React.ReactElement) => { Object.assign(store.getInitialState(), store.getState()); return renderToStaticMarkup(element); };
  // --- Crear borrador desde una propuesta: enlazado, abierto en el editor, y la propuesta no cambia -----------------------
  reset();
  {
    const projectsBefore = structuredClone(store.getState().projects);
    const result = createQuotationFromProposal('p-1', { ...ALL_CONVERSION_BLOCKS });
    assert(result.ok, result.ok ? '' : result.error);
    const state = store.getState();
    const created = state.quotations.find((q) => q.id === result.id);
    assert(created);
    assert.equal(created.status, 'draft');
    assert.equal(created.sourceProjectId, 'p-1');
    assert.equal(created.clientId, 'cli-1', 'el cliente del directorio pasa enlazado (existe)');
    assert.match(created.number ?? '', /^COT-\d{4}-0001$/, 'número local');
    assert.equal(state.activeView, 'quotation-editor');
    assert.equal(state.activeQuotationId, result.id);
    assert.equal(computeQuotationTotals(created).totalCents, toCents(calculateProjectFinancialSummary(p1).contractPriceUSD));
    assert.deepEqual(state.projects, projectsBefore, 'la propuesta de origen no se modifica (igualdad profunda)');
  }
  // Cliente de la propuesta que ya no está en el directorio: no se enlaza (la misma regla que rechaza `invalid_client`).
  {
    const result = createQuotationFromProposal('p-4', { ...ALL_CONVERSION_BLOCKS });
    assert(result.ok, result.ok ? '' : result.error);
    const created = store.getState().quotations.find((q) => q.id === result.id);
    assert.equal(created?.clientId, undefined);
    assert.equal(created?.client.name, 'Hotel Brisas del Este');
    assert(result.notices.some((n) => /directorio/.test(n)));
  }
  // Papelera, inexistente y LECTOR: error, nada se crea.
  {
    const count = store.getState().quotations.length;
    const trashed = createQuotationFromProposal('p-2', { ...ALL_CONVERSION_BLOCKS });
    assert.equal(trashed.ok, false);
    assert.equal(createQuotationFromProposal('p-404', { ...ALL_CONVERSION_BLOCKS }).ok, false);
    store.setState({ syncSettings: { ...store.getState().syncSettings, currentUser: reader as never } });
    const denied = createQuotationFromProposal('p-1', { ...ALL_CONVERSION_BLOCKS });
    assert.equal(denied.ok, false);
    if (!denied.ok) assert.match(denied.error, /rol/);
    store.setState({ syncSettings: { ...store.getState().syncSettings, currentUser: null } });
    assert.equal(store.getState().quotations.length, count);
  }
  // --- Listas enlazadas: por propuesta y por cliente, sin las borradas --------------------------------------------------
  {
    const second = createQuotationFromProposal('p-1', { ...ALL_CONVERSION_BLOCKS, client: false });
    assert(second.ok);
    const other = createQuotationFromProposal('p-3', { ...ALL_CONVERSION_BLOCKS });
    assert(other.ok);
    const state = store.getState();
    const fromP1 = quotationsFromProposal(state.quotations, 'p-1', state.quotationDeletionQueue);
    assert.equal(fromP1.length, 2);
    assert(fromP1.every((q) => q.sourceProjectId === 'p-1'));
    assert.deepEqual(quotationsForClient(state.quotations, 'cli-1').map((q) => q.sourceProjectId), ['p-1'], 'por clientId: la segunda se creó sin cliente');
    assert.equal(quotationsFromProposal(state.quotations, '').length, 0);
    // Eliminar una cotización la quita de las listas.
    assert(store.getState().deleteQuotationRecord(fromP1[0].id).ok);
    const after = store.getState();
    assert.equal(quotationsFromProposal(after.quotations, 'p-1', after.quotationDeletionQueue).length, 1);
    // Una copia antigua que aún la tuviera en la lista también la ignora (borrado en cola).
    assert.equal(quotationsFromProposal([...after.quotations, fromP1[0]], 'p-1', after.quotationDeletionQueue).length, 1);
  }
  // --- Propuesta de origen: estado del enlace --------------------------------------------------------------------------
  {
    const projects = store.getState().projects;
    assert.equal(sourceProposalLink(projects, undefined).state, 'none');
    assert.equal(sourceProposalLink(projects, 'p-1').state, 'available');
    assert.equal(sourceProposalLink(projects, 'p-2').state, 'trashed');
    assert.equal(sourceProposalLink(projects, 'p-404').state, 'missing');
  }
  // --- Propuestas convertibles: sin papelera, búsqueda por cliente (sin acentos) y carpeta, más recientes primero ----------
  {
    const { projects, folders } = store.getState();
    assert.deepEqual(convertibleProposals(projects, folders).map((p) => p.id), ['p-3', 'p-1', 'p-4']);
    assert.deepEqual(convertibleProposals(projects, folders, 'comercial').map((p) => p.id), ['p-1'], 'por carpeta');
    assert.deepEqual(convertibleProposals(projects, folders, 'cibao').map((p) => p.id), ['p-3']);
    assert.deepEqual(convertibleProposals(projects, folders, 'SP-2024').length, 3, 'por código');
    assert.deepEqual(convertibleProposals(projects, folders, 'papelera'), []);
  }
  // --- Enlazar o quitar la propuesta de origen desde el editor (solo el enlace) -------------------------------------------
  {
    const blank = store.getState().createQuotationRecord({});
    assert(blank.ok);
    const actions = quotationEditorActions(store.getState, blank.quotation.id);
    assert.equal(actions.edit((c) => setSourceProject(c, 'p-3')), null);
    const linked = store.getState().quotations.find((q) => q.id === blank.quotation.id);
    assert.equal(linked?.sourceProjectId, 'p-3');
    assert.deepEqual(linked?.items, [], 'enlazar no importa contenido');
    assert.equal(actions.edit((c) => setSourceProject(c, null)), null);
    const unlinked = store.getState().quotations.find((q) => q.id === blank.quotation.id);
    assert.equal(unlinked && 'sourceProjectId' in unlinked ? unlinked.sourceProjectId : undefined, undefined);
  }
  // --- Puntos de entrada y listas en la interfaz ------------------------------------------------------------------------
  reset();
  {
    const created = createQuotationFromProposal('p-1', { ...ALL_CONVERSION_BLOCKS });
    assert(created.ok);
    store.setState({ activeView: 'project-hub', activeProjectId: 'p-1' });
    const hub = render(React.createElement(ProjectHubView));
    assert.match(hub, /Crear cotización/);
    assert.match(hub, /aria-label="Cotizaciones creadas desde esta propuesta"/);
    assert.match(hub, /COT-\d{4}-0001/, 'número resaltado en la lista');
    assert.match(hub, /US\$ /, 'total en su moneda');
    const clientPanel = render(React.createElement(ClientDetailPanel, { client, readOnly: false }));
    assert.match(clientPanel, /aria-label="Cotizaciones del cliente"/);
    assert.match(clientPanel, /COT-\d{4}-0001/);
    const catalog = render(React.createElement(QuotationsHub));
    assert.match(catalog, /aria-haspopup="menu"/, '«Nueva» abre un menú (En blanco / Desde una propuesta)');
    // Papelera: el resumen no ofrece crear cotización.
    store.setState({ activeProjectId: 'p-2' });
    assert.doesNotMatch(render(React.createElement(ProjectHubView)), /Crear cotización/);
    // LECTOR: tampoco.
    store.setState({ activeProjectId: 'p-1', syncSettings: { ...store.getState().syncSettings, currentUser: reader as never } });
    const readOnlyHub = render(React.createElement(ProjectHubView));
    assert.doesNotMatch(readOnlyHub, /Crear cotización/);
    assert.match(readOnlyHub, /Cotizaciones creadas desde esta propuesta/, 'la lista sí se ve');
    store.setState({ syncSettings: { ...store.getState().syncSettings, currentUser: null } });
    // Función apagada: ningún punto de entrada ni lista.
    store.setState({ localFeatureSettings: { ...DEFAULT_FEATURE_SETTINGS, quotations: false } });
    const off = render(React.createElement(ProjectHubView));
    assert.doesNotMatch(off, /Crear cotización/);
    assert.doesNotMatch(off, /Cotizaciones creadas desde esta propuesta/);
    const offClient = render(React.createElement(ClientDetailPanel, { client, readOnly: false }));
    assert.doesNotMatch(offClient, /Cotizaciones del cliente/);
    store.setState({ localFeatureSettings: { ...DEFAULT_FEATURE_SETTINGS } });
  }
  // --- Diálogo: propuesta preseleccionada, cinco bloques, papelera fuera, roles ARIA -------------------------------------
  {
    const html = render(React.createElement(ConvertProposalDialog, { initialProjectId: 'p-1', onClose: () => undefined }));
    assert.match(html, /<dialog[^>]*aria-modal="true"[^>]*aria-labelledby="[^"]+"[^>]*aria-describedby="[^"]+"/);
    assert.match(html, /Crear cotización desde una propuesta/);
    assert.match(html, /La propuesta no se modifica\. El borrador queda enlazado a ella\./);
    assert.equal((html.match(/type="radio"/g) ?? []).length, 3, 'tres propuestas accesibles (sin la de la papelera)');
    assert.match(html, /<input type="radio" name="qconv-proposal" checked="" value="p-1"/);
    assert.equal((html.match(/type="checkbox"[^>]*checked=""/g) ?? []).length, 5);
    for (const label of ['Cliente enlazado', 'Equipos y materiales', 'Documentos', 'Moneda y tasa', 'Condiciones y vigencia']) assert.match(html, new RegExp(label));
    assert.match(html, /5 de 5 bloques seleccionados/);
    assert.doesNotMatch(html, /En papelera/);
    assert.match(html, /aria-label="Cerrar"/);
    assert.doesNotMatch(html, /disabled=""[^>]*>Crear borrador/, 'con propuesta elegida se puede crear');
    // Preseleccionada fuera del primer tramo o de la búsqueda: sigue a la vista, nunca hay una selección oculta.
    store.setState({ projects: [...store.getState().projects, ...Array.from({ length: 60 }, (_, i) => proposal(`bulk-${i}`, (p) => { p.client.name = `Lote ${i}`; p.updatedAt = '2026-11-26T00:00:00Z'; }))] });
    const many = render(React.createElement(ConvertProposalDialog, { initialProjectId: 'p-4', onClose: () => undefined }));
    assert.equal((many.match(/type="radio"/g) ?? []).length, 51, '50 a la vez y la elegida');
    assert.match(many, /checked="" value="p-4"/);
    assert.match(many, /Se muestran 50 de 63/);
    store.setState({ projects: store.getState().projects.filter((p) => !p.id.startsWith('bulk-')) });
    const none = render(React.createElement(ConvertProposalDialog, { onClose: () => undefined }));
    assert.match(none, /disabled=""[^>]*>Crear borrador/, 'sin propuesta elegida no');
  }
  // --- Editor: la propuesta de origen se ve, se abre y se degrada sin romper ---------------------------------------------
  {
    const state = store.getState();
    const quotation = state.quotations[0];
    store.setState({ activeQuotationId: quotation.id, activeView: 'quotation-editor' });
    const available = render(React.createElement(QuotationEditorView));
    assert.match(available, /Propuesta de origen/);
    assert.match(available, /Ver propuesta/);
    store.setState({ projects: state.projects.map((p) => (p.id === 'p-1' ? { ...p, isDeleted: true } : p)) });
    const trashed = render(React.createElement(QuotationEditorView));
    assert.match(trashed, /La propuesta de origen está en la papelera\./);
    assert.doesNotMatch(trashed, /Ver propuesta/);
    store.setState({ projects: state.projects.filter((p) => p.id !== 'p-1') });
    const missing = render(React.createElement(QuotationEditorView));
    assert.match(missing, /La propuesta de origen ya no está disponible/);
    assert.match(missing, /Quitar enlace/, 'en borrador se puede quitar el enlace roto');
    // Sin enlace, en borrador: «Enlazar propuesta…».
    store.setState({ projects: state.projects, quotations: state.quotations.map((q) => (q.id === quotation.id ? { ...q, sourceProjectId: undefined } : q)) });
    assert.match(render(React.createElement(QuotationEditorView)), /Enlazar propuesta…/);
  }
  // --- (8) Editor: lista de propuestas perezosa y selector estrecho de la propuesta de origen ----------------------------
  {
    const html = render(React.createElement(QuotationEditorView));
    assert.match(html, /Enlazar propuesta…/);
    assert.doesNotMatch(html, /<option value="p-3"/, 'las propuestas del selector no se calculan al pintar');
    const { projects, folders } = store.getState();
    assert.deepEqual(sourceProposalOptions(projects, folders).map((o) => o.id), ['p-3', 'p-1', 'p-4']);
    assert.match(sourceProposalOptions(projects, folders)[1].label, /CENTRO MEDICO HISPANICO · Final · SP-2024-089 · carpeta Comercial/);
    const source = selectSourceProject({ projects }, 'p-1');
    const edited = projects.map((p) => (p.id === 'p-3' ? { ...p, updatedAt: '2026-11-27T00:00:00Z' } : p));
    assert.equal(selectSourceProject({ projects: edited }, 'p-1'), source, 'editar otra propuesta no cambia la referencia');
    assert.equal(selectSourceProject({ projects }, undefined), undefined);
  }
  // --- (7) Foco al cerrar y (9) cambiar un bloque limpia el error del diálogo --------------------------------------------
  {
    const button = { isConnected: true } as unknown as HTMLElement;
    const opener = { isConnected: true } as unknown as HTMLElement;
    assert.equal(closeFocusTarget({ current: button }, opener), button, 'vuelve al botón «Nueva cotización»');
    assert.equal(closeFocusTarget({ current: null }, opener), opener);
    assert.equal(closeFocusTarget(undefined, opener), opener);
    assert.equal(closeFocusTarget({ current: { isConnected: false } as unknown as HTMLElement }, opener), opener, 'un botón ya desmontado no');
    const next = toggleBlockChoice({ blocks: { ...ALL_CONVERSION_BLOCKS }, error: 'La propuesta ya no está disponible.' }, 'items');
    assert.equal(next.error, null);
    assert.equal(next.blocks.items, false);
    assert.equal(next.blocks.client, true);
  }
  // --- (1) Con descuentos y líneas gravadas el borrador cuadra: no hay aviso de diferencia. Solo el resto de un descuento
  // mayor que la parte sin ITBIS deja una diferencia exacta, visible junto al resumen, fuera de los avisos plegados -------
  {
    const discounted = proposal('p-disc', (p) => {
      p.client.name = 'Con descuento';
      p.financials = { ...p.financials, applyITBISExemption: false, customITBISSavedUSD: undefined, customDiscounts: [{ id: 'd', description: 'Cierre', type: 'percentage', value: 10 }] };
    });
    const residual = proposal('p-resto', (p) => {
      p.client.name = 'Descuento mayor';
      p.specs = { ...p.specs, pricingMode: 'direct_watt', pricePerWattUSD: 0.2 };
      p.financials = {
        ...p.financials,
        customItems: [
          { id: 'x-tax', description: 'Transformador', quantity: 2, unit: 'UD', unitPriceUSD: 1_500, exonerateITBIS: false, applyMargin: false },
        ],
        customDiscounts: [{ id: 'd', description: 'Liquidación', type: 'percentage', value: 60 }],
      };
    });
    store.setState({ projects: [...store.getState().projects, discounted, residual] });
    assert.doesNotMatch(render(React.createElement(ConvertProposalDialog, { initialProjectId: 'p-disc', onClose: () => undefined })), /qconv-difference/, 'exención apagada con 10 %: cuadra, sin aviso');
    const html = render(React.createElement(ConvertProposalDialog, { initialProjectId: 'p-resto', onClose: () => undefined }));
    const line = /<p class="qconv-difference">([^<]+)<\/p>/.exec(html);
    assert(line, 'la diferencia del resto se ve');
    assert.match(line[1], /^El total quedará US\$ [\d,]+\.\d\d por debajo del de la propuesta: US\$ [\d,]+\.\d\d del descuento superan las líneas sin ITBIS y se descuentan de todo el documento, ITBIS incluido\.$/);
    assert.equal(html.indexOf('qconv-difference') > html.indexOf('qconv-foot'), true, 'en el pie, no en el plegado');
    assert.doesNotMatch(render(React.createElement(ConvertProposalDialog, { initialProjectId: 'p-3', onClose: () => undefined })), /qconv-difference/, 'si cuadra no se muestra');
    assert.equal(totalDifferenceText({ totalDifferenceCents: 0, totalDifferenceReason: null, residualDiscountCents: 0 }, 'USD'), null);
    assert.equal(totalDifferenceText({ totalDifferenceCents: -22_444, totalDifferenceReason: 'residual_discount', residualDiscountCents: 411_500 }, 'USD'), 'El total quedará US$ 224.44 por debajo del de la propuesta: US$ 4,115.00 del descuento superan las líneas sin ITBIS y se descuentan de todo el documento, ITBIS incluido.');
    assert.equal(totalDifferenceText({ totalDifferenceCents: 3, totalDifferenceReason: 'other', residualDiscountCents: 0 }, 'DOP'), 'El total quedará RD$ 0.03 por encima del de la propuesta: revisa los importes del borrador.');
  }
  // --- Menú «⋯» de la propuesta en el listado: «Crear cotización» y las ya enlazadas --------------------------------------
  {
    const { proposalMenuQuotation } = await import('../features/quotations/proposalMenu');
    reset();
    const state = () => store.getState();
    const menu = (id: string, enabled = true) => proposalMenuQuotation(state().projects.find((p) => p.id === id)!, {
      enabled, user: state().syncSettings.currentUser, quotations: state().quotations, deletionQueue: state().quotationDeletionQueue,
    });
    // Sin cotizaciones enlazadas: solo «Crear cotización», habilitada.
    assert.deepEqual(menu('p-1'), { create: { disabledReason: null }, linked: [] });
    // Con cotizaciones enlazadas: la más reciente primero, con su número (para abrirla desde el menú).
    const first = createQuotationFromProposal('p-1', { ...ALL_CONVERSION_BLOCKS });
    const second = createQuotationFromProposal('p-1', { ...ALL_CONVERSION_BLOCKS });
    assert(first.ok && second.ok);
    const linked = menu('p-1').linked;
    assert.equal(linked.length, 2);
    assert.deepEqual(new Set(linked.map((q) => q.id)), new Set([first.id, second.id]));
    assert(linked.every((q) => /^COT-\d{4}-\d{4}$/.test(q.label)), 'cada una con su número');
    assert.deepEqual(menu('p-3').linked, [], 'solo las de esta propuesta');
    // Una con borrado en cola ya no se ofrece.
    store.setState({ quotationDeletionQueue: [{ id: first.id } as never] });
    assert.deepEqual(menu('p-1').linked.map((q) => q.id), [second.id]);
    store.setState({ quotationDeletionQueue: [] });
    // Papelera, LECTOR o función apagada: no se ofrece crear ni abrir.
    assert.deepEqual(menu('p-2'), { create: null, linked: [] });
    assert.deepEqual(menu('p-1', false), { create: null, linked: [] });
    store.setState({ syncSettings: { ...state().syncSettings, currentUser: reader as never } });
    const asReader = menu('p-1');
    assert.equal(asReader.create, null, 'un LECTOR no crea cotizaciones');
    assert.equal(asReader.linked.length, 2, 'pero sí puede abrir las enlazadas');
    store.setState({ syncSettings: { ...state().syncSettings, currentUser: null } });
    // Propuesta incompleta: se ve deshabilitada con el motivo (ADR 0009).
    const incomplete = structuredClone(state().projects.find((p) => p.id === 'p-3')!);
    incomplete.specs = { ...incomplete.specs, panels: [] };
    const blocked = proposalMenuQuotation(incomplete, { enabled: true, user: null, quotations: [], deletionQueue: [] });
    assert(blocked.create && typeof blocked.create.disabledReason === 'string' && blocked.create.disabledReason.length > 0, 'incompleta: deshabilitada con motivo');
  }
});

await section('QuotationsFeature', async () => {
  // --- Registro ---------------------------------------------------------------------------------------------------------
  const feature = APPLICATION_FEATURES.find((f) => f.id === 'quotations');
  assert.ok(feature, 'la función quotations está registrada');
  assert.equal(feature.title, 'Cotizaciones');
  assert.equal(feature.stage, 'beta');
  assert.equal(feature.defaultEnabled, true);
  assert.equal(feature.available, true);
  assert.equal(feature.visibilityWhenDisabled, 'hidden');
  assert.equal(DEFAULT_FEATURE_SETTINGS.quotations, true);
  assert.deepEqual(Object.keys(DEFAULT_FEATURE_SETTINGS).sort(), ['netMeteringRegimeSelector', 'quotations', 'selfConsumptionProjection']);
  // --- Lectura compatible: una o dos claves se leen y la que falta toma su valor por defecto ------------------------------
  assert.deepEqual(normalizeFeatureSettings({ selfConsumptionProjection: true, netMeteringRegimeSelector: false }), {
    selfConsumptionProjection: true, netMeteringRegimeSelector: false, quotations: true,
  });
  assert.deepEqual(normalizeFeatureSettings({ selfConsumptionProjection: false }), { selfConsumptionProjection: false, netMeteringRegimeSelector: true, quotations: true });
  assert.equal(normalizeFeatureSettings({ selfConsumptionProjection: false, netMeteringRegimeSelector: true, quotations: false }).quotations, false);
  assert.equal(normalizeFeatureSettings({ quotations: 'no' }).quotations, true, 'un valor no booleano toma el defecto');
  assert.equal(isCompatibleFeatureSettings({ selfConsumptionProjection: false }), true);
  assert.equal(isCompatibleFeatureSettings({ selfConsumptionProjection: false, netMeteringRegimeSelector: true }), true);
  assert.equal(isCompatibleFeatureSettings({ selfConsumptionProjection: false, netMeteringRegimeSelector: true, quotations: false }), true);
  assert.equal(isCompatibleFeatureSettings({ selfConsumptionProjection: false, quotations: 'sí' }), false);
  assert.equal(isCompatibleFeatureSettings({ selfConsumptionProjection: false, other: true }), false);
  // --- Escritura: solo la forma completa de tres claves (un cliente anterior no puede sobrescribirla) ---------------------
  assert.equal(isFeatureSettings({ selfConsumptionProjection: true, netMeteringRegimeSelector: false }), false, '2.9.x envía dos claves: 400');
  assert.equal(isFeatureSettings({ selfConsumptionProjection: true }), false);
  assert.equal(isFeatureSettings({ selfConsumptionProjection: true, netMeteringRegimeSelector: false, quotations: false }), true);
  assert.equal(isFeatureSettings({ selfConsumptionProjection: true, netMeteringRegimeSelector: false, quotations: false, extra: true }), false);
  // --- Lectura según la versión del cliente -------------------------------------------------------------------------------
  assert.ok((compareSemver(FEATURE_POLICY_V3_CLIENT_VERSION, FEATURE_POLICY_V2_CLIENT_VERSION) ?? 0) > 0);
  assert.ok((compareSemver(FEATURE_POLICY_V3_CLIENT_VERSION, '2.9.4') ?? 0) > 0, 'la versión publicada actual (2.9.4) es anterior');
  const stored = { selfConsumptionProjection: true, netMeteringRegimeSelector: false, quotations: false };
  assert.deepEqual(featureSettingsForClient(stored, null), { selfConsumptionProjection: true });
  assert.deepEqual(featureSettingsForClient(stored, 'desktop/2.7.4'), { selfConsumptionProjection: true });
  assert.deepEqual(featureSettingsForClient(stored, 'desktop/2.9.4'), { selfConsumptionProjection: true, netMeteringRegimeSelector: false }, '2.9.x valida exactamente sus dos claves');
  assert.deepEqual(featureSettingsForClient(stored, `desktop/${FEATURE_POLICY_V3_CLIENT_VERSION}`), stored);
  assert.deepEqual(featureSettingsForClient({ selfConsumptionProjection: false, netMeteringRegimeSelector: true }, `desktop/${FEATURE_POLICY_V3_CLIENT_VERSION}`), {
    selfConsumptionProjection: false, netMeteringRegimeSelector: true, quotations: true,
  }, 'una fila guardada con dos claves se completa con el defecto');
  assert.equal(quotationsFeatureEnabled(normalizeFeatureSettings(stored)), false);
  assert.equal(quotationsFeatureEnabled(DEFAULT_FEATURE_SETTINGS), true);
  const initial = { ...useSimulationStore.getState() };
  /** renderToStaticMarkup lee la instantánea de servidor del store (su estado inicial): se alinea con el actual. */
  const syncServerSnapshot = () => Object.assign(useSimulationStore.getInitialState(), useSimulationStore.getState());
  const originalFetch = globalThis.fetch;
  const serverUrl = 'https://qa.example.invalid';
  const user = { id: 'u-q', name: 'QA', email: 'qa@example.invalid', role: 'ADMIN' as const, organizationId: 'org-q' };
  try {
    // Respuesta de la API anterior (dos claves): aceptada y completada.
    globalThis.fetch = (async () => Response.json({ organizationId: user.organizationId, version: 3, settings: { selfConsumptionProjection: false, netMeteringRegimeSelector: false } })) as typeof fetch;
    assert.deepEqual((await requestFeaturePolicy(serverUrl, 'synthetic', user.organizationId)).settings, { selfConsumptionProjection: false, netMeteringRegimeSelector: false, quotations: true });
    globalThis.fetch = (async () => Response.json({ organizationId: user.organizationId, version: 4, settings: { selfConsumptionProjection: false, netMeteringRegimeSelector: true, quotations: false } })) as typeof fetch;
    assert.equal((await requestFeaturePolicy(serverUrl, 'synthetic', user.organizationId)).settings.quotations, false);
    // Política de la organización guardada con dos claves (estado persistido por 2.9.x): la función queda activada.
    const scope = featureScope(serverUrl, user.organizationId);
    useSimulationStore.setState({
      syncSettings: { ...initial.syncSettings, serverUrl, authToken: 'synthetic', currentUser: user },
      organizationFeaturePolicies: { [scope]: { organizationId: user.organizationId, version: 2, settings: { selfConsumptionProjection: false, netMeteringRegimeSelector: true } as never } },
    });
    assert.equal(effectiveFeatureSettings(useSimulationStore.getState()).quotations, true);
    // --- Botón del dock principal: solo con la función activa ---------------------------------------------------------
    const dock = () => { syncServerSnapshot(); return renderToStaticMarkup(React.createElement(PrimaryIconDock)); };
    useSimulationStore.setState({ syncSettings: { ...initial.syncSettings, currentUser: null, authToken: null }, localFeatureSettings: { ...DEFAULT_FEATURE_SETTINGS }, activeView: 'quotations-hub' });
    assert.match(dock(), /aria-label="Cotizaciones"/);
    assert.match(dock(), /aria-label="Cotizaciones"[^>]*aria-current="page"|aria-current="page"[^>]*aria-label="Cotizaciones"/, 'marcado como página actual');
    useSimulationStore.setState({ localFeatureSettings: { ...DEFAULT_FEATURE_SETTINGS, quotations: false } });
    assert.doesNotMatch(dock(), /aria-label="Cotizaciones"/);
    // --- Apagar la función estando en el catálogo o el editor vuelve a Inicio, sin escribir nada más -------------------
    assert.equal(isQuotationsView('quotations-hub'), true);
    assert.equal(isQuotationsView('quotation-editor'), true);
    assert.equal(isQuotationsView('clients-hub'), false);
    for (const view of ['quotations-hub', 'quotation-editor'] as const) {
      useSimulationStore.setState({ activeView: view, activeQuotationId: 'q-open' });
      const before = useSimulationStore.getState();
      enforceQuotationsFeature();
      const after = useSimulationStore.getState();
      assert.equal(after.activeView, 'dashboard', `${view} → dashboard`);
      assert.equal(after.quotations, before.quotations);
      assert.equal(after.quotationChanges, before.quotationChanges);
      assert.equal(after.activeQuotationId, 'q-open', 'solo cambia la vista');
    }
    useSimulationStore.setState({ activeView: 'clients-hub' });
    enforceQuotationsFeature();
    assert.equal(useSimulationStore.getState().activeView, 'clients-hub', 'otras vistas no cambian');
    useSimulationStore.setState({ activeView: 'quotations-hub', localFeatureSettings: { ...DEFAULT_FEATURE_SETTINGS } });
    enforceQuotationsFeature();
    assert.equal(useSimulationStore.getState().activeView, 'quotations-hub', 'con la función activa no cambia nada');
  } finally {
    globalThis.fetch = originalFetch;
    useSimulationStore.setState(initial, true);
    syncServerSnapshot();
  }
  // --- Claves que gestiona el servidor para la versión de cada cliente ---------------------------------------------------
  const V2 = `desktop/${FEATURE_POLICY_V2_CLIENT_VERSION}`;
  const V3 = `desktop/${FEATURE_POLICY_V3_CLIENT_VERSION}`;
  assert.deepEqual(featureKeysForClient(null), ['selfConsumptionProjection']);
  assert.deepEqual(featureKeysForClient('desktop/2.9.4'), ['selfConsumptionProjection', 'netMeteringRegimeSelector']);
  assert.deepEqual(featureKeysForClient(`desktop/${FEATURE_POLICY_V3_CLIENT_VERSION}-beta.1`), ['selfConsumptionProjection', 'netMeteringRegimeSelector'], 'una prerrelease es anterior');
  assert.deepEqual(featureKeysForClient(V3), ['selfConsumptionProjection', 'netMeteringRegimeSelector', 'quotations']);
  // Guardar: cada versión envía exactamente sus claves; un cliente anterior a V3 nunca puede tocar `quotations`.
  const three = { selfConsumptionProjection: true, netMeteringRegimeSelector: false, quotations: false };
  const two = { selfConsumptionProjection: true, netMeteringRegimeSelector: false };
  assert.equal(isFeatureSettingsForClient(three, 'desktop/2.9.4'), false, 'tres claves desde 2.9.4: rechazado');
  assert.equal(isFeatureSettingsForClient(three, V2), false);
  assert.equal(isFeatureSettingsForClient(two, 'desktop/2.9.4'), true);
  assert.equal(isFeatureSettingsForClient(two, V3), false);
  assert.equal(isFeatureSettingsForClient(three, V3), true);
  assert.equal(isFeatureSettingsForClient({ selfConsumptionProjection: true }, 'desktop/2.7.4'), false, 'anteriores a V2 no guardan');
  assert.equal(isFeatureSettingsForClient({ selfConsumptionProjection: true }, null), false);
  assert.deepEqual(managedFeatureKeys(two), ['selfConsumptionProjection', 'netMeteringRegimeSelector']);
  assert.deepEqual(managedFeatureKeys({ ...three, extra: true, quotations: 'no' }), ['selfConsumptionProjection', 'netMeteringRegimeSelector']);
  {
    const snapshot = { ...useSimulationStore.getState() };
    const syncServerSnapshot = () => Object.assign(useSimulationStore.getInitialState(), useSimulationStore.getState());
    const scope = featureScope(serverUrl, user.organizationId);
    try {
      // Respuesta de dos claves (cliente que se identifica anterior a V3): `quotations` no la gestiona el servidor.
      globalThis.fetch = (async () => Response.json({ organizationId: user.organizationId, version: 7, settings: two })) as typeof fetch;
      const policy = await requestFeaturePolicy(serverUrl, 'synthetic', user.organizationId);
      assert.deepEqual(policy.managedFeatures, ['selfConsumptionProjection', 'netMeteringRegimeSelector']);
      assert.equal(policy.settings.quotations, true, 'para mostrarla vale su defecto');
      // Guardar otra función con esa política no inventa ni envía `quotations` (no pisa el valor de otro ADMIN).
      const bodies: unknown[] = [];
      globalThis.fetch = (async (_url: string, init?: RequestInit) => {
        if (init?.method === 'PATCH') bodies.push(JSON.parse(String(init.body)));
        return Response.json({ organizationId: user.organizationId, version: 8, settings: { ...two, selfConsumptionProjection: false } });
      }) as typeof fetch;
      useSimulationStore.setState({
        syncSettings: { ...initial.syncSettings, serverUrl, authToken: 'synthetic', currentUser: user },
        organizationFeaturePolicies: { [scope]: policy },
        featurePolicyRequest: { scope, status: 'ready' },
      });
      await useSimulationStore.getState().saveOrganizationFeaturePolicy({ selfConsumptionProjection: false, netMeteringRegimeSelector: false, quotations: false });
      assert.deepEqual(bodies, [{ settings: { selfConsumptionProjection: false, netMeteringRegimeSelector: false }, baseVersion: 7 }]);
      assert.deepEqual(useSimulationStore.getState().organizationFeaturePolicies[scope].managedFeatures, ['selfConsumptionProjection', 'netMeteringRegimeSelector']);
      // Ajustes: el interruptor de una función que el servidor no gestiona para esta versión está deshabilitado y lo explica.
      const html = () => { syncServerSnapshot(); return renderToStaticMarkup(React.createElement(ApplicationFeaturesSection)); };
      const quotationsSwitch = (markup: string) => /<button[^>]*aria-labelledby="feature-title-quotations"[^>]*>/.exec(markup)?.[0] ?? '';
      let markup = html();
      assert.match(quotationsSwitch(markup), /disabled=""/);
      assert.match(markup, new RegExp(`Disponible para la organización a partir de la versión ${FEATURE_POLICY_V3_CLIENT_VERSION.replace(/\./g, '\\.')} del cliente`));
      assert.doesNotMatch(/<button[^>]*aria-labelledby="feature-title-selfConsumptionProjection"[^>]*>/.exec(markup)?.[0] ?? '', /disabled=""/);
      // Con la política de tres claves, el interruptor se puede usar y la nota desaparece.
      useSimulationStore.setState({ organizationFeaturePolicies: { [scope]: { organizationId: user.organizationId, version: 9, settings: normalizeFeatureSettings(three), managedFeatures: ['selfConsumptionProjection', 'netMeteringRegimeSelector', 'quotations'] } } });
      markup = html();
      assert.doesNotMatch(quotationsSwitch(markup), /disabled=""/);
      assert.doesNotMatch(markup, /Disponible para la organización a partir/);
      // Sin sesión (preferencia local) todas se pueden cambiar.
      useSimulationStore.setState({ syncSettings: { ...initial.syncSettings, currentUser: null, authToken: null } });
      assert.doesNotMatch(quotationsSwitch(html()), /disabled=""/);
    } finally {
      globalThis.fetch = originalFetch;
      useSimulationStore.setState(snapshot, true);
      syncServerSnapshot();
    }
  }
});

await section('QuotationsHub', async () => {
  // Import dinámico: el dock lateral pinta la marca (`.png`), que `assetStub` resuelve una vez registrado.
  const { QuotationsHub } = await import('../components/quotations/hub/QuotationsHub');
  const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8');
  const TODAY = localIsoDate();
  const line = (id: string, description: string, quantity: number, unit: string, priceCents: number) =>
    ({ id, kind: 'item' as const, description, quantity, unit, unitPriceCents: priceCents, discountPct: 0, taxable: true });
  /** Plantilla de referencia de Electsun: seis líneas gravadas en DOP (subtotal 30,480.00, ITBIS 5,486.40, total 35,966.40). */
  const reference: QuotationRecord = {
    ...emptyQuotationContent(TODAY),
    id: 'q-ref',
    number: 'COT-2026-0147',
    version: 1,
    baseVersion: 1,
    createdById: '',
    createdBy: 'Local',
    createdAt: '2026-11-23T10:00:00.000Z',
    updatedAt: '2026-11-23T10:00:00.000Z',
    projectLabel: 'Alimentación de planta eléctrica',
    client: { name: 'Sr. Miguel Bona', attention: 'Sr. Miguel Bona', taxId: '', phone: '829-696-9863', email: '', address: '' },
    issuer: { name: 'M&A Electsun SRL', taxId: '', address: 'Plaza Toledo, Local 307, Santo Domingo', phone: '809-378-6590', email: '', website: '', logo: '' },
    items: [
      line('l1', 'Pies alambre 10.0 mm² negro', 250, 'pies', 3_920),
      line('l2', 'Breaker europeo 63 A / 2P', 1, 'UD', 98_000),
      line('l3', 'Breaker doble tiro 100 A / 6P', 1, 'UD', 600_000),
      line('l4', 'Pies cable UTP cat. 5 blindado', 150, 'pies', 1_200),
      line('l5', 'Pies tubería LQT 3/4 y accesorios', 50, 'pies', 6_800),
      line('l6', 'Mano de obra y gastos operativos', 1, 'UD', 850_000),
      { id: 'l7', kind: 'detail', description: 'Incluye canalización existente', quantity: 1, unit: '', unitPriceCents: 0, discountPct: 0, taxable: false },
    ],
    notes: 'Pago del 70% con la orden y 30% al concluir.',
    attachments: [{ id: 'a1', fileName: 'breaker.pdf', fileSize: 1000, pageCount: 2, title: 'Ficha técnica — breaker 63 A', uploadedAt: '2026-11-23T10:00:00.000Z', mode: 'include', origin: 'manual' }],
  };
  const usdIssued: QuotationRecord = {
    ...reference,
    id: 'q-usd',
    number: 'COT-2026-0146',
    status: 'issued',
    currency: 'USD',
    exchangeRate: 60,
    issueDate: '2026-01-02',
    validUntil: '2026-01-10',
    client: { ...reference.client, name: 'Residencial Vista Sol' },
    sourceProjectId: 'p-1',
    items: [{ ...line('u1', 'Sistema 12 kWp', 1, 'UD', 1_845_000), taxable: false }],
    attachments: [],
  };
  const initial = { ...useSimulationStore.getState() };
  /** renderToStaticMarkup lee la instantánea de servidor del store (su estado inicial): se alinea con el actual. */
  const syncServerSnapshot = () => Object.assign(useSimulationStore.getInitialState(), useSimulationStore.getState());
  const render = () => { syncServerSnapshot(); return renderToStaticMarkup(React.createElement(QuotationsHub)); };
  const renderDock = (props: React.ComponentProps<typeof QuotationDetailDock>) => { syncServerSnapshot(); return renderToStaticMarkup(React.createElement(QuotationDetailDock, props)); };
  try {
    // --- Estado vacío ---------------------------------------------------------------------------------------------------
    useSimulationStore.setState({ quotations: [], quotationChanges: {}, quotationDeletionQueue: [], folders: [], syncSettings: { ...initial.syncSettings, currentUser: null, authToken: null } });
    const empty = render();
    assert.match(empty, /Todavía no hay cotizaciones/);
    assert.match(empty, /Nueva cotización/);
    assert.doesNotMatch(empty, /Papelera|Desde una propuesta/, 'sin entradas de fases posteriores');
    assert.match(empty, /Plantillas y firmas/, 'acceso al gestor de plantillas, firmas y sellos');
    assert.doesNotMatch(empty, /Sincronizar/);
    // --- Catálogo con datos (modo local: se puede escribir) -------------------------------------------------------------
    useSimulationStore.setState({ quotations: [reference, usdIssued] });
    const html = render();
    assert.match(html, /COT-2026-0147/);
    assert.match(html, /RD\$ 35,966\.40/, 'total formateado de la plantilla de referencia');
    assert.match(html, /US\$ 18,450\.00/);
    assert.match(html, />Borrador<\/span>/, 'estado al final de la fila');
    assert.match(html, />Vencida<\/span>/, 'estado efectivo: emitida con vigencia pasada');
    assert.match(html, /Venció 10 ene 2026/);
    assert.match(html, /Desde propuesta/);
    assert.match(html, /Alimentación de planta eléctrica/);
    assert.match(html, /Nueva cotización/);
    assert.match(html, /aria-label="Seleccionar COT-2026-0147"/);
    // Dock de detalle de la primera (la más reciente): De/Para, ítems, totales, nota y adjuntos.
    assert.match(html, /M&amp;A Electsun SRL/);
    assert.match(html, /5,486\.40/, 'ITBIS');
    assert.match(html, /30,480\.00/, 'subtotal');
    assert.match(html, /<dt>Total general<\/dt><dd>RD\$ 35,966\.40<\/dd>/, 'el dock nombra el total como la hoja');
    // Precio oculto en el documento: el dock (interno) muestra el importe con la marca, y el total no cambia.
    const hiddenDock = renderDock({ quotation: { ...reference, items: reference.items.map((l) => (l.id === 'l3' ? { ...l, hidePrice: true as const } : l)) }, today: TODAY, readOnly: false });
    assert.equal(hiddenDock.split('data-price-hidden="true"').length - 1, 1, 'una línea marcada');
    assert.match(hiddenDock, /title="Precio oculto en el documento"/);
    assert.match(hiddenDock, /RD\$ 35,966\.40/, 'sigue sumando');
    assert.match(html, /Incluye canalización existente/);
    assert.match(html, /Pago del 70%/);
    assert.match(html, /Ficha técnica — breaker 63 A/);
    assert.match(html, /En el PDF/);
    assert.match(html, />Duplicar</);
    assert.match(html, />Eliminar</);
    // Estado en un selector de la barra de la lista (antes de la moneda), con el recuento de cada vista.
    const status = /<select[^>]*aria-label="Estado"[^>]*>(.*?)<\/select>/.exec(html)?.[1] ?? '';
    assert.match(status, /<option value="all" selected="">Todos los estados \(2\)<\/option>/);
    assert.match(status, />Borradores \(1\)</);
    assert.match(status, />Emitidas \(0\)</);
    assert.match(status, />Vencidas \(1\)</);
    assert.ok(html.indexOf('aria-label="Estado"') < html.indexOf('Todas las monedas'), 'el estado va antes de la moneda');
    assert.match(html, /<h1>Todas las cotizaciones<\/h1>/, 'el título sigue la vista');
    // Dock lateral como el de Inicio: marca, «Cotizaciones» con su lista, Equipo, Carpetas y la cuenta; sin papelera.
    const sidebar = /<aside[^>]*aria-label="Cotizaciones, equipo y carpetas"[^>]*>(.*)<\/aside>/.exec(html)?.[1] ?? '';
    assert.ok(sidebar, 'dock lateral de cotizaciones');
    assert.doesNotMatch(html, /class="qh-nav"/, 'sin la columna de vistas por estado');
    assert.match(sidebar, />SolarSim</);
    assert.match(sidebar, />PRO</);
    assert.match(sidebar, />Cotizaciones</);
    assert.match(sidebar, />Equipo</);
    assert.match(sidebar, />Carpetas</);
    assert.match(sidebar, /Sin carpetas creadas/);
    assert.doesNotMatch(sidebar, /Papelera/, 'las cotizaciones no tienen papelera');
    assert.match(sidebar, /title="COT-2026-0147 · Sr\. Miguel Bona"/, 'cada cotización con número y cliente');
    assert.match(sidebar, />Local<\/span>/, 'autor de las cotizaciones locales en Equipo');
    assert.match(sidebar, /draggable="true"/, 'se arrastran a una carpeta');
    assert.match(html, /<tr draggable="true" data-id="q-ref"/, 'las filas de la lista también se arrastran');
    // Un indicador por grupo con su importe en RD$ (la emitida vencida se convierte con su tasa: 18,450 × 60).
    const kpi = (id: string) => new RegExp(`<li class="qh-kpi" data-kpi="${id}">(.*?)</li>`).exec(html)?.[1] ?? '';
    assert.match(kpi('expired'), /Vencidas/);
    assert.match(kpi('expired'), /RD\$ 1,107,000\.00/, 'la emitida vencida suma en Vencidas');
    assert.match(kpi('expired'), /1 cotización/);
    assert.match(kpi('issued'), /Emitidas por responder/);
    assert.match(kpi('issued'), /RD\$ 0\.00/, 'y no en Emitidas por responder');
    assert.match(kpi('draft'), /RD\$ 35,966\.40/);
    assert.match(kpi('accepted'), /RD\$ 0\.00/);
    // --- LECTOR: ve todo y no tiene acciones de escritura ---------------------------------------------------------------
    useSimulationStore.setState({ syncSettings: { ...initial.syncSettings, serverUrl: 'https://qa.example.invalid', authToken: 'synthetic', currentUser: { id: 'u-r', name: 'Lectora', email: 'r@example.invalid', role: 'LECTOR', organizationId: 'org' } } });
    const reader = render();
    assert.match(reader, /COT-2026-0147/);
    assert.match(reader, /RD\$ 35,966\.40/);
    assert.match(reader, />Borrador<\/span>/);
    for (const write of [/Nueva cotización/, />Duplicar</, />Eliminar</, />Emitir</, />Anular</, /Seleccionar COT/, /Mover a carpeta/, />Editar</])
      assert.doesNotMatch(reader, write, `sin ${write}`);
    assert.match(reader, />Ver</, 'puede abrir la cotización para consultarla');
    assert.doesNotMatch(reader, /draggable="true"/, 'LECTOR: nada se arrastra a carpetas');
    // La sincronización es automática: sin botón «Sincronizar» (tampoco con sesión).
    assert.doesNotMatch(reader, /Sincronizar|Sincronizando/);
    // --- Transiciones del dock = canTransitionQuotation ----------------------------------------------------------------
    useSimulationStore.setState({ syncSettings: { ...initial.syncSettings, currentUser: null, authToken: null } });
    const labels: Record<QuotationStatus, string> = { issued: 'Emitir', accepted: 'Marcar aceptada', rejected: 'Marcar rechazada', void: 'Anular', draft: 'Reabrir' };
    for (const from of Object.keys(labels) as QuotationStatus[]) {
      const dock = renderDock({ quotation: { ...reference, status: from }, today: TODAY, readOnly: false });
      for (const to of Object.keys(labels) as QuotationStatus[]) {
        const offered = new RegExp(`>${labels[to]}</button>`).test(dock);
        assert.equal(offered, canTransitionQuotation(from, to), `${from} → ${to}`);
      }
    }
    // --- Conflictos: se explican y ofrecen las dos resoluciones ----------------------------------------------------------
    const user = { id: 'u-w', name: 'Editora', email: 'w@example.invalid', role: 'EDITOR' as const, organizationId: 'org' };
    useSimulationStore.setState({ syncSettings: { ...initial.syncSettings, serverUrl: 'https://qa.example.invalid', authToken: 'synthetic', currentUser: user } });
    const dockWith = (change: object, deletionQueue: object[] = []) => {
      useSimulationStore.setState({ quotationChanges: { [reference.id]: { revision: 'r', baseVersion: 1, ownerId: user.id, ...change } }, quotationDeletionQueue: deletionQueue as never });
      return renderDock({ quotation: reference, today: TODAY, readOnly: false });
    };
    const version = dockWith({ serverQuotation: { ...reference, version: 4 } });
    assert.match(version, /Otro miembro cambió esta cotización/);
    assert.match(version, /Usar la del servidor/);
    assert.match(version, /Conservar la mía/);
    assert.match(dockWith({ serverDeleted: true }), /Otro miembro eliminó esta cotización/);
    // Conflicto de otra cuenta de este equipo: se explica, sin acciones.
    const foreign = dockWith({ ownerId: 'u-otra', serverQuotation: { ...reference, version: 6 } });
    assert.match(foreign, /Otro miembro cambió esta cotización/);
    assert.match(foreign, /solo esa cuenta puede resolverlo/);
    assert.doesNotMatch(foreign, /Usar la del servidor|Conservar la mía/);
    // Rechazo de una revisión anterior (superado por una edición): no se muestra como rechazo activo.
    const stale = dockWith({ revision: 'r2', rejected: { revision: 'r1', status: 400, error: 'Error viejo.' } });
    assert.doesNotMatch(stale, /El servidor rechazó|Error viejo/);
    assert.match(stale, /Cambios pendientes de publicar/);
    assert.match(dockWith({ serverQuotation: { ...reference, version: 5 }, deletionConflict: true }), /La eliminaste/);
    assert.match(dockWith({ rejected: { revision: 'r', status: 409, code: 'quotation_locked', error: 'La cotización está bloqueada.' } }), /El servidor rechazó[^<]*La cotización está bloqueada\./);
    useSimulationStore.setState({ quotationChanges: {} });
    const refusedDeletion = renderDock({ quotation: reference, today: TODAY, readOnly: false });
    assert.doesNotMatch(refusedDeletion, /Usar la del servidor/);
    useSimulationStore.setState({ quotationDeletionQueue: [{ id: reference.id, ownerId: user.id, baseVersion: 1, rejected: { status: 403, error: 'Sin permiso.' } }] });
    assert.match(renderDock({ quotation: reference, today: TODAY, readOnly: false }), /rechazó eliminarla[^<]*Sin permiso\./);
    useSimulationStore.setState({ quotationDeletionQueue: [] });
    // --- Fila descriptiva sin cantidad (p. ej. «Incluye descuento…» de una conversión): celda de cantidad vacía, no «0» --
    const withNote: QuotationRecord = {
      ...reference,
      items: [...reference.items, { id: 'note-1', kind: 'detail', description: 'Incluye descuento: Cierre (10 %) −RD$ 100.00', quantity: 0, unit: '', unitPriceCents: 0, discountPct: 0, taxable: false }],
    };
    const noteDock = renderDock({ quotation: withNote, today: TODAY, readOnly: false });
    assert.match(noteDock, /<tr data-kind="detail"><td>Incluye descuento: Cierre \(10 %\) −RD\$ 100\.00<\/td><td><\/td><td><\/td><td><\/td><\/tr>/, 'sin «0» en la cantidad');
    // --- Espacio reservado sobre la cápsula flotante del Asistente: no tapa «Eliminar» en el pie del dock -------------
    useSimulationStore.setState({ appAssistantEnabled: true });
    assert.doesNotMatch(render(), /data-assistant="off"/, 'con asistente activo se reserva el hueco inferior');
    useSimulationStore.setState({ appAssistantEnabled: false });
    assert.match(render(), /class="quotations-hub"[^>]*data-assistant="off"/, 'sin asistente el hueco se libera');
  } finally {
    useSimulationStore.setState(initial, true);
    syncServerSnapshot();
  }
  // --- Margen inferior sobre la cápsula del Asistente en las vistas del módulo de cotizaciones ------------------------
  {
    const hubCss = read('../components/quotations/hub/quotations-hub.css');
    assert.match(hubCss, /--qh-fab-clearance:\s*66px;/);
    assert.match(hubCss, /\.quotations-hub\[data-assistant="off"\]\s*\{\s*--qh-fab-clearance:\s*0px;\s*\}/);
    assert.match(hubCss, /\.qh-main\s*\{[^}]*calc\(22px \+ var\(--qh-fab-clearance\)\)/);
    assert.match(hubCss, /\.qh-dock\s*\{[^}]*calc\(100dvh - 44px - var\(--qh-fab-clearance\)\)/);
    assert.match(hubCss, /calc\(100dvh - 270px - var\(--qh-fab-clearance\)\)/);
  }
  // --- Sincronización automática: al abrir el catálogo con sesión y autosync, una pasada; nunca un botón manual ---------
  {
    const hubSource = read('../components/quotations/hub/QuotationsHub.tsx');
    assert.doesNotMatch(hubSource, /RefreshCw|setSyncing|'Sincronizar'/, 'sin botón ni estado de «Sincronizar»');
    assert.match(hubSource, /queueMicrotask\(\(\) => \{ void syncQuotationsOnOpen\(useSimulationStore\.getState\(\)\); \}\)/, 'tras los efectos de App: no duplica la sincronización de arranque');
    const { shouldSyncQuotationsOnOpen } = await import('../features/quotations/hubSync');
    const user = { id: 'u', name: 'U', email: 'u@example.invalid', role: 'EDITOR' as const, organizationId: 'org' };
    assert.equal(shouldSyncQuotationsOnOpen({ authToken: 'synthetic', currentUser: user, autoSyncEnabled: true }), true);
    assert.equal(shouldSyncQuotationsOnOpen({ authToken: 'synthetic', currentUser: user, autoSyncEnabled: false }), false, 'respeta el autosync apagado');
    assert.equal(shouldSyncQuotationsOnOpen({ authToken: null, currentUser: user, autoSyncEnabled: true }), false, 'sesión expirada');
    assert.equal(shouldSyncQuotationsOnOpen({ authToken: 'synthetic', currentUser: null, autoSyncEnabled: true }), false, 'sin cuenta');
    // El aviso de la porción no manda a un botón que ya no existe.
    const slice = read('../store/slices/quotationSlice.ts');
    assert.doesNotMatch(slice, /Revisa y sincroniza/);
  }
});

// Dock lateral de Cotizaciones (docs/QUOTATIONS.md#catálogo): adaptación del dock de Inicio con la misma marca, árbol,
// carpetas y pie de cuenta. «Cotizaciones» (vista general), «Equipo» (filtro por autor) y «Carpetas» (filtro, lista y
// destino de arrastre); sin papelera. El arrastre usa su propio tipo MIME y nunca `text/plain` (ids de propuestas).
await section('QuotationsTreeSidebar', async () => {
  // Import dinámico: la marca del dock es un `.png`, que `assetStub` resuelve una vez registrado.
  const { QuotationsTreeSidebar } = await import('../components/quotations/hub/QuotationsTreeSidebar');
  const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8');
  const TODAY = '2026-12-01';
  let sequence = 0;
  const quotation = (patch: Partial<QuotationRecord> = {}): QuotationRecord => {
    sequence++;
    return {
      ...emptyQuotationContent(TODAY),
      id: `q-${sequence}`,
      number: `COT-2026-${String(sequence).padStart(4, '0')}`,
      version: 1, baseVersion: 1, createdById: 'u-1', createdBy: 'Ana Pérez',
      createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z',
      client: { name: `Cliente ${sequence}`, attention: '', taxId: '', phone: '', email: '', address: '' },
      ...patch,
    };
  };
  const general = quotation({ client: { name: 'Residencial Vista Sol', attention: '', taxId: '', phone: '', email: '', address: '' } });
  const unnumbered = quotation({ number: null, client: { name: '', attention: '', taxId: '', phone: '', email: '', address: '' }, createdBy: 'Luis' });
  const vip = quotation({ folderId: 'f-vip', createdBy: 'luis' });
  const hiddenOne = quotation({ folderId: 'f-hidden' });
  const quotations = [general, unnumbered, vip, hiddenOne];
  const folders: ProjectFolder[] = [
    { id: 'f-vip', name: 'Clientes VIP', color: '#3b82f6', createdAt: '2026-11-01T00:00:00.000Z' },
    { id: 'f-hidden', name: 'Archivo', hideFromGeneral: true, visibility: 'private', createdAt: '2026-11-02T00:00:00.000Z' },
    { id: 'f-empty', name: 'Sin uso', createdAt: '2026-11-03T00:00:00.000Z' },
  ];
  const noop = () => undefined;
  const props = {
    quotations, folders, hiddenFolderIds: new Set(['f-hidden']), folderId: null as string | null, author: null as string | null, selectedId: null as string | null,
    readOnly: false, onShowAll: noop, onFolder: noop, onAuthor: noop, onSelect: noop, onOpen: noop, onMove: noop,
  };
  const initial = { ...useSimulationStore.getState() };
  const syncServerSnapshot = () => Object.assign(useSimulationStore.getInitialState(), useSimulationStore.getState());
  const render = (patch: Partial<typeof props> = {}) => { syncServerSnapshot(); return renderToStaticMarkup(React.createElement(QuotationsTreeSidebar, { ...props, ...patch })); };
  /** Marcado desde la sección `label` (`data-tree-section`) hasta la siguiente. */
  const section = (html: string, label: string) => html.split('data-tree-section="').find((part) => part.startsWith(`${label}"`)) ?? '';
  try {
    useSimulationStore.setState({ syncSettings: { ...initial.syncSettings, currentUser: null, authToken: null } });
    // ── 1. Marca, árbol y pie: el mismo cromo que Inicio ──────────────────────────────────────────────────────────────
    const html = render();
    assert.match(html, /^<aside[^>]*aria-label="Cotizaciones, equipo y carpetas"/);
    assert.match(html, /style="width:290px"/, 'ancho inicial del dock de Inicio');
    assert.match(html, /src="\/assets\/electsun-emblem-transparent\.png"/);
    assert.match(html, />SolarSim<\/h2>/);
    assert.match(html, /cursor-col-resize/, 'asa para cambiar el ancho');
    assert.doesNotMatch(html, /Papelera|Propuestas/);
    // ── 2. «Cotizaciones»: vista general (sin carpetas ocultas), seleccionada sin filtros, con su lista ───────────────
    const all = section(html, 'quotations');
    assert.match(all, /aria-pressed="true"[^>]*>.*?>Cotizaciones<.*?>3<\/span>/, 'seleccionada y con 3 (la de la carpeta oculta no cuenta)');
    assert.match(all, /title="COT-2026-0001 · Residencial Vista Sol"/);
    assert.match(all, /title="Sin número · Sin cliente"/);
    assert.match(all, /title="COT-2026-0003 · Cliente 3"/, 'la de una carpeta visible también está en la vista general');
    assert.doesNotMatch(all, /COT-2026-0004/, 'la de la carpeta oculta no');
    assert.equal((all.match(/draggable="true"/g) ?? []).length, 3, 'cada cotización se arrastra');
    const filtered = section(render({ folderId: 'f-vip' }), 'quotations');
    assert.match(filtered, /aria-pressed="false"[^>]*>.*?>Cotizaciones</, 'con una carpeta activa no está seleccionada');
    assert.match(section(render({ author: 'Luis' }), 'quotations'), /aria-pressed="false"/, 'ni con un autor');
    assert.match(section(render({ selectedId: general.id }), 'quotations'), new RegExp(`aria-current="true"[^>]*title="COT-2026-0001`), 'la seleccionada en el catálogo se marca');
    // ── 3. Equipo: autores distintos (sin duplicar por mayúsculas) con sus cotizaciones de la vista general ───────────
    const team = section(html, 'team');
    assert.match(team, />Ana Pérez<\/span>.*?>1<\/span>/, 'la de la carpeta oculta no cuenta');
    assert.match(team, />Luis<\/span>.*?>2<\/span>/, '«Luis» y «luis» son el mismo miembro');
    assert.doesNotMatch(team, />luis</);
    assert.match(section(render({ author: 'Luis' }), 'team'), /aria-pressed="true"[^>]*>.*?Luis/);
    // ── 4. Carpetas: color, oculta, privada, recuento, edición de administrador y la activa desplegada ───────────────
    const tree = section(html, 'folders');
    assert.match(tree, /Crear Nueva Carpeta \(Admin\)/, 'modo local: administrador');
    assert.equal((tree.match(/title="Editar Carpeta"/g) ?? []).length, 3);
    assert.match(tree, /aria-label="Carpeta privada"/);
    assert.match(tree, /title="Oculta de la vista general de cotizaciones"/);
    assert.match(tree, /color:#3b82f6/);
    assert.match(tree, /Clientes VIP<\/span>.*?>1<\/span>/);
    assert.doesNotMatch(tree, /COT-2026-0003/, 'carpetas plegadas');
    const active = section(render({ folderId: 'f-vip' }), 'folders');
    assert.match(active, /aria-pressed="true"[^>]*>.*?Clientes VIP/);
    assert.match(active, /title="COT-2026-0003 · Cliente 3"/, 'la carpeta activa se despliega con sus cotizaciones');
    assert.match(section(render({ folderId: 'f-empty' }), 'folders'), /Arrastra cotizaciones aquí/);
    assert.match(section(render({ folderId: 'f-empty', readOnly: true }), 'folders'), /Sin cotizaciones/);
    assert.match(section(render({ folders: [] }), 'folders'), /Sin carpetas creadas.*\+ Crear primera carpeta/);
    // Avisos de carpetas (los mismos que Inicio, pieza común): fallo de sincronización y conflicto con sus resoluciones.
    useSimulationStore.setState({
      folderSyncFeedback: 'No se pudieron sincronizar las carpetas.',
      folderChanges: { 'f-vip': { revision: 'r', baseVersion: 1, serverFolder: { ...folders[0], name: 'Clientes VIP (servidor)' } } },
    });
    const notices = section(render(), 'folders');
    assert.match(notices, /role="status"[^>]*>.*No se pudieron sincronizar las carpetas\..*Sincronizar carpetas/);
    assert.match(notices, /role="alert"[^>]*>.*La carpeta «Clientes VIP \(servidor\)» cambió en el servidor\..*Usar versión del servidor.*Guardar mis cambios/);
    useSimulationStore.setState({ folderSyncFeedback: null, folderChanges: {} });
    assert.doesNotMatch(section(render(), 'folders'), /Sincronizar carpetas|cambió en el servidor/, 'sin avisos no se pinta nada');
    assert.match(read('../components/quotations/hub/QuotationsTreeSidebar.tsx'), /<SidebarFolderSyncNotices \/>/);
    // Conflicto de otra cuenta: sin «Editar», con el motivo en un ⓘ.
    useSimulationStore.setState({ folderChanges: { 'f-vip': { revision: 'r', ownerId: 'otra', baseVersion: 1, serverDeleted: true } } });
    const foreign = section(render(), 'folders');
    assert.doesNotMatch(foreign, /Editar la carpeta «Clientes VIP»/);
    assert.match(foreign, /Editar la carpeta «Sin uso»/);
    assert.match(foreign, /aria-label="Conflicto de otra cuenta en «Clientes VIP»"/);
    useSimulationStore.setState({ folderChanges: {} });
    // ── 5. LECTOR: sin crear ni editar carpetas, y nada se arrastra ───────────────────────────────────────────────────
    useSimulationStore.setState({ syncSettings: { ...initial.syncSettings, serverUrl: 'https://qa.example.invalid', authToken: 'synthetic', currentUser: { id: 'u-r', name: 'Lectora', email: 'r@example.invalid', role: 'LECTOR', organizationId: 'org' } } });
    const reader = render({ readOnly: true, folderId: 'f-vip' });
    assert.doesNotMatch(reader, /Crear Nueva Carpeta|Editar Carpeta|draggable="true"/);
    assert.match(reader, /Empresa y cuentas/, 'pie de cuenta con sesión');
    assert.match(section(reader, 'team'), /^.*?>Lectora<\/span>/, 'la cuenta actual encabeza Equipo');
  } finally {
    useSimulationStore.setState(initial, true);
    syncServerSnapshot();
  }
  // ── 6. Arrastre: tipo propio, nunca `text/plain`; lo de Inicio (ids de propuestas) no se acepta aquí ──────────────────
  {
    const written = new Map<string, string>();
    const transfer = { setData: (type: string, value: string) => { written.set(type, value); }, effectAllowed: 'all' };
    writeQuotationDrag(transfer as unknown as DataTransfer, 'q-9');
    assert.deepEqual([...written], [[QUOTATION_DRAG_MIME, 'q-9']]);
    assert.equal(transfer.effectAllowed, 'move');
    assert.equal(QUOTATION_DRAG_MIME, 'application/x-solarsim-quotation');
    const incoming = (data: Record<string, string>) => ({ types: Object.keys(data), getData: (type: string) => data[type] ?? '' }) as unknown as DataTransfer;
    assert.equal(readQuotationDrag(incoming({ [QUOTATION_DRAG_MIME]: 'q-9' })), 'q-9');
    assert.equal(readQuotationDrag(incoming({ 'text/plain': 'p-1' })), null, 'una propuesta arrastrada desde Inicio no se mueve aquí');
    assert.equal(hasQuotationDrag(incoming({ 'text/plain': 'p-1' })), false);
    assert.equal(hasQuotationDrag(incoming({ [QUOTATION_DRAG_MIME]: '' })), true, 'durante el arrastre solo se ven los tipos');
    // El dock de Inicio lee solo `text/plain`, así que una cotización (sin `text/plain`) nunca se toma por una propuesta.
    const mainDock = read('../components/dashboard/sidebar/SolarCoreTreeSidebar.tsx');
    assert.match(mainDock, /getData\('text\/plain'\)/);
    assert.doesNotMatch(read('../components/quotations/hub/quotationDrag.ts'), /text\/plain/);
    assert.doesNotMatch(read('../components/quotations/hub/QuotationsTreeSidebar.tsx'), /text\/plain/);
    assert.doesNotMatch(read('../components/quotations/hub/QuotationsList.tsx'), /text\/plain/);
  }
});


await section('editor: precio oculto por línea y «Total general»', async () => {
  const { ItemsSection } = await import('../components/quotations/editor/ContentSections');
  const item = (id: string, extra: Partial<QuotationContent['items'][number]> = {}) => ({ id, kind: 'item' as const, description: `Ítem ${id}`, quantity: 1, unit: 'UD', unitPriceCents: 100_000, discountPct: 0, taxable: true, ...extra });
  const content = emptyQuotationContent('2026-12-16', { items: [item('a'), item('b', { hidePrice: true })] });
  const render = (readOnly: boolean) => renderToStaticMarkup(React.createElement(ItemsSection, { content, readOnly, edit: () => null, catalog: [], catalogContext: () => ({}) as never }));
  const html = render(false);
  // Control por línea (botón conmutador en «⋯») y marca visible en la fila de la que lo tiene.
  assert.match(html, /aria-pressed="false"[^>]*aria-label="Ocultar el precio de la línea 1 en el documento"|aria-label="Ocultar el precio de la línea 1 en el documento"[^>]*aria-pressed="false"/);
  assert.match(html, /aria-pressed="true"[^>]*aria-label="Ocultar el precio de la línea 2 en el documento"|aria-label="Ocultar el precio de la línea 2 en el documento"[^>]*aria-pressed="true"/);
  assert.equal(html.split('data-price-hidden="true"').length - 1, 1, 'solo la línea 2 se marca');
  assert.match(html, /Precio oculto en el documento/);
  assert.match(html, /<dt>Total general RD\$<\/dt><dd>2,360\.00<\/dd>/, 'suma también la oculta (2 × 1,000 + ITBIS)');
  // Bloqueada: sin control, pero la marca sigue visible.
  const locked = render(true);
  assert.doesNotMatch(locked, /Ocultar el precio de la línea/);
  assert.equal(locked.split('data-price-hidden="true"').length - 1, 1);
});

// Sello y firma provisionales de fábrica de Electsun: los borradores sin sello ni firma propios los imprimen; lo que suba
// el usuario (biblioteca «Firmas y sellos» o perfil de la empresa) manda; emitir fija la copia y lo emitido no cambia.
await section('Sello y firma provisionales de Electsun', async () => {
  const { ELECTSUN_PROVISIONAL_SIGNATURE_BASE64: SIGN, ELECTSUN_PROVISIONAL_STAMP_BASE64: STAMP } = await import('../assets/electsunStampAndSignature');
  const { ELECTSUN_BRAND_COMPANY, provisionalSealFor, provisionalSignatureImageFor } = await import('../features/brand/electsunBrand');
  const { newDocumentCompany, provisionalSignatureForIssuer, provisionalStampForIssuer } = await import('../features/quotations/issuer');
  const { frozenDesignOnIssue, printedSignature, printedStamp } = await import('../features/quotations/library');
  const { checkDocumentDataUrl, DOCUMENT_IMAGE_TYPES } = await import('../../shared/fileSignatures');
  const { DEFAULT_LOCAL_COMPANY } = await import('../types');
  const { QUOTATION_LIBRARY_LIMITS } = await import('../../shared/quotations');
  // Los dos PNG son imágenes válidas de firma/sello y caben en el límite de la biblioteca (512 KB).
  for (const image of [STAMP, SIGN]) assert.ok(checkDocumentDataUrl(image, { allowed: DOCUMENT_IMAGE_TYPES, maxBytes: QUOTATION_LIBRARY_LIMITS.signatureImageBytes }).ok);

  const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
  // ── Quién recibe el provisional ──
  const now = '2026-12-17T00:00:00.000Z';
  const org: CompanyProfile = { ...DEFAULT_LOCAL_COMPANY, id: 'org-company', name: 'Electsun S.R.L.', organizationId: 'org', organizationProfileFields: ['name'], createdAt: now, updatedAt: now };
  assert.equal(provisionalSealFor(ELECTSUN_BRAND_COMPANY), STAMP, 'la marca de fábrica');
  assert.equal(provisionalSealFor(DEFAULT_LOCAL_COMPANY), STAMP, 'el local de fábrica sin configurar');
  assert.equal(provisionalSealFor(org), STAMP, 'la organización sin sello enviado por el servidor');
  assert.equal(provisionalSealFor({ ...org, signatureSealBase64: PNG, organizationProfileFields: ['name', 'signatureSealBase64'] }), null, 'un sello propio del perfil manda');
  assert.equal(provisionalSealFor({ ...org, signatureSealBase64: '', organizationProfileFields: ['name', 'signatureSealBase64'] }), null, 'quitado por ADMIN (`\'\'`): sin sello');
  const other: CompanyProfile = { ...DEFAULT_LOCAL_COMPANY, id: 'otra', name: 'Otra Empresa', rncOrId: '101-00000-1', createdAt: now, updatedAt: now };
  assert.equal(provisionalSealFor(other), null, 'otra empresa nunca recibe el sello de Electsun');
  assert.equal(provisionalSignatureImageFor(other), null);
  assert.equal(provisionalSignatureImageFor(org), SIGN);
  assert.equal(provisionalStampForIssuer([], { name: 'Electsun S.R.L.', taxId: '' }), STAMP, 'sin membretes, el emisor con el nombre de la marca');
  assert.equal(provisionalSignatureForIssuer([], { name: 'ELECTSUN SRL', taxId: '' }), SIGN);
  assert.equal(provisionalStampForIssuer([other], { name: 'Otra Empresa', taxId: '101-00000-1' }), null);
  assert.equal(provisionalStampForIssuer([DEFAULT_LOCAL_COMPANY], { name: 'Electsun S.R.L.', taxId: '' }), STAMP, 'el local de fábrica lleva el nombre de la marca');

  // ── Borrador: provisional sin biblioteca; la biblioteca y el sello del membrete mandan ──
  const sig = (id: string, kind: 'signature' | 'stamp', extra: Partial<QuotationSignature> = {}): QuotationSignature => ({
    id, kind, name: id, role: '', image: PNG, isDefault: true, version: 0, baseVersion: 0, createdById: '', createdBy: '', createdAt: now, updatedAt: now, ...extra,
  });
  const design = { ...emptyQuotationContent('2026-12-17').design, showSignature: true, showStamp: true };
  const draft = { status: 'draft' as const, design, seller: 'Idali' };
  assert.deepEqual(printedSignature(draft, [], SIGN), { name: 'Idali', role: '', image: SIGN }, 'firma provisional con el vendedor bajo la raya');
  assert.equal(printedStamp(draft, [], null, STAMP), STAMP);
  const library = [sig('mi-firma', 'signature', { name: 'Mayler', role: 'Gerente' }), sig('mi-sello', 'stamp', { image: 'data:image/png;base64,c3RhbXA=' })];
  assert.deepEqual(printedSignature(draft, library, SIGN), { name: 'Mayler', role: 'Gerente', image: PNG }, 'la firma de la biblioteca manda');
  assert.equal(printedStamp(draft, library, null, STAMP), 'data:image/png;base64,c3RhbXA=', 'el sello de la biblioteca manda');
  assert.equal(printedStamp(draft, [], 'seal-membrete', STAMP), 'seal-membrete', 'el sello del perfil de la empresa manda');
  assert.equal(printedSignature({ ...draft, design: { ...design, showSignature: false } }, [], SIGN), null);
  assert.equal(printedStamp({ ...draft, design: { ...design, showStamp: false } }, [], null, STAMP), null);

  // ── Bloqueada: su copia fija; sin copia, nunca el provisional (no se reescribe hacia atrás) ──
  const frozen = { status: 'issued' as const, design: { ...design, signature: { name: 'Mayler', role: 'Gerente', image: PNG }, stampImage: 'data:image/png;base64,c3RhbXA=' } };
  assert.deepEqual(printedSignature(frozen, [], SIGN), { name: 'Mayler', role: 'Gerente', image: PNG });
  assert.equal(printedStamp(frozen, [], null, STAMP), 'data:image/png;base64,c3RhbXA=');
  const legacy = { status: 'issued' as const, design };
  assert.equal(printedSignature(legacy, [], SIGN), null, 'emitida sin copia: sin firma, como siempre');
  assert.equal(printedStamp(legacy, [], null, STAMP), null, 'emitida sin copia: sin sello provisional');
  // Emitir fija el provisional solo si es lo que imprimía; el sello del membrete sigue como antes (sin copia).
  const provisional = { stamp: STAMP, signature: SIGN };
  const issuedDesign = frozenDesignOnIssue({ design, seller: 'Idali' }, [], null, provisional);
  assert.deepEqual([issuedDesign.signature, issuedDesign.stampImage], [{ name: 'Idali', role: '', image: SIGN }, STAMP]);
  assert.equal(frozenDesignOnIssue({ design, seller: 'Idali' }, [], 'seal-membrete', provisional).stampImage, undefined);
  assert.deepEqual(frozenDesignOnIssue({ design, seller: 'Idali' }, library, null, provisional).signature, { name: 'Mayler', role: 'Gerente', image: PNG });
  assert.equal(validateQuotationContent({ ...emptyQuotationContent('2026-12-17'), design: issuedDesign }).ok, true, 'la copia provisional es válida para la API');

  // ── En el store: emitir un borrador de Electsun sin biblioteca fija el provisional; lo emitido no cambia ──
  const api = () => store.getState();
  const setSignatures = (items: QuotationSignature[]) =>
    store.setState((s) => ({ quotationLibrary: { ...s.quotationLibrary, signatures: { ...s.quotationLibrary.signatures, items } } }));
  setSignatures([]);
  const line = { id: 'l1', kind: 'item' as const, description: 'Panel', quantity: 1, unit: 'UD', unitPriceCents: 100_00, discountPct: 0, taxable: true };
  const created = api().createQuotationRecord({ client: { name: 'Hotel', attention: '', taxId: '', phone: '', email: '', address: '' }, items: [line], seller: 'Idali', design, issuer: issuerFromCompany(newDocumentCompany(api())!) });
  assert.ok(created.ok);
  const qid = created.ok ? created.quotation.id : '';
  const get = () => api().quotations.find((x) => x.id === qid)!;
  assert.ok(provisionalStampForIssuer(api().companies, get().issuer) === STAMP, `el emisor de fábrica es Electsun (${get().issuer.name})`);
  assert.ok(api().setQuotationStatus(qid, 'issued').ok);
  assert.deepEqual(get().design.signature, { name: 'Idali', role: '', image: SIGN });
  assert.equal(get().design.stampImage, STAMP);
  // Subir una firma y un sello reales después no altera la emitida.
  setSignatures(library);
  assert.deepEqual(printedSignature(get(), library, SIGN), { name: 'Idali', role: '', image: SIGN });
  assert.equal(printedStamp(get(), library, null, STAMP), STAMP);
  // Reabierta, sigue la biblioteca; al volver a emitir se fija la real.
  assert.ok(api().setQuotationStatus(qid, 'draft').ok);
  assert.equal(printedStamp(get(), library, null, STAMP), 'data:image/png;base64,c3RhbXA=', 'el borrador reabierto sigue la biblioteca');
  assert.equal(printedSignature(get(), library, SIGN)?.name, 'Mayler');
  assert.ok(api().setQuotationStatus(qid, 'issued').ok);
  assert.deepEqual(get().design.signature, { name: 'Mayler', role: 'Gerente', image: PNG });
  assert.equal(get().design.stampImage, 'data:image/png;base64,c3RhbXA=');

  // ── Fuentes SVG digitalizadas de Electsun y coincidencia exacta con los PNG incrustados ──
  for (const svgPath of ['src/assets/electsun-stamp.svg', 'src/assets/electsun-signature.svg']) {
    const svg = readFileSync(path.join(process.cwd(), svgPath), 'utf8');
    assert.ok(svg.includes('<svg') && /width="\d+"/.test(svg) && /height="\d+"/.test(svg) && /viewBox="/.test(svg), `${svgPath}: SVG válido con dimensiones explícitas`);
    assert.ok(!/<script\b|<text\b/i.test(svg), `${svgPath}: sin scripts ni dependencia de fuentes`);
  }
  assert.equal(STAMP, `data:image/png;base64,${readFileSync(path.join(process.cwd(), 'src/assets/electsun-sello-provisional.png')).toString('base64')}`, 'sello PNG sincronizado');
  assert.equal(SIGN, `data:image/png;base64,${readFileSync(path.join(process.cwd(), 'src/assets/electsun-firma-provisional.png')).toString('base64')}`, 'firma PNG sincronizada');
});

done();
