import { applyDocumentTextPatch, documentTextsPatch, getDocumentTextDefinition, isDocumentSectionId, listDocumentTexts, resolveDocumentText, type DocumentSectionId } from '../../../shared/documentTexts';
import { energyCalculationMode } from '../../../shared/applicationFeatures';
import { PDF_COLOR_THEMES } from '../../constants/pdfThemes';
import { documentTextContextFor } from '../../utils/documentTextContext';
import { effectiveFeatureSettings } from '../application/featurePolicy';
import type { ProjectSimulation } from '../../types';
import { applyDocumentClientEdit } from '../../domain/projectEdit';
import { withSectionVisible, type DocumentLayout } from '../../../shared/documentLayout';
import { assistantProjectId } from '../assistant/assistantScope';
import { proposalSubject, textChangeRows } from './documentTextLog';
import { editProject, findVisibleProject, fingerprint, pickFields, readyProject, requireEditableProject, store, type NativeHandler } from './nativeTools';
import { foldText } from '../../../shared/text';

/** Propuesta abierta según el selector canónico: en dashboard/hubs `activeProjectId` solo recuerda la última visitada. */
const openProposalId = () => assistantProjectId(store().activeView, store().activeProjectId);
const contextFor = (project: ProjectSimulation) => {
  const s = store();
  return documentTextContextFor(s, project, energyCalculationMode(effectiveFeatureSettings(s)));
};

/** Antes → después de cada texto con su etiqueta legible; `after` es el proyecto ya editado (o simulado al preparar). */
function textRows(values: Record<string, string | null>, before: ProjectSimulation, after: ProjectSimulation) {
  const ctxBefore = contextFor(before);
  const ctxAfter = contextFor(after);
  return textChangeRows(Object.entries(values).map(([key, value]) => ({
    label: getDocumentTextDefinition(key)!.label,
    before: resolveDocumentText(key, before, ctxBefore).text,
    after: resolveDocumentText(key, after, ctxAfter).text,
    reset: value === null,
  })));
}

/** Writes document texts on any proposal by id (not only the open one), with the same rules as the inline editor. */
function textsPlan(proposalId: string, values: Record<string, string | null>, title: string) {
  const project = requireEditableProject(proposalId);
  // Todo o nada: una clave desconocida rechaza el lote entero y lo dice.
  const unknown = Object.keys(values).filter((key) => !getDocumentTextDefinition(key));
  if (unknown.length) throw new Error(`Textos del documento desconocidos: ${unknown.join(', ')}. No se aplicó ningún cambio; consulta las claves con list_document_texts.`);
  const patch = documentTextsPatch(values, project, contextFor(project)); // validates before queueing
  const simulated = { ...project, ...applyDocumentTextPatch({ customization: project.customization || {}, client: project.client }, patch) } as ProjectSimulation;
  return readyProject(title, textRows(values, project, simulated), () => {
    const current = requireEditableProject(proposalId);
    const ok = store().updateProjectById(current.id, (p) => {
      const next = applyDocumentTextPatch({ customization: p.customization || {}, client: p.client }, documentTextsPatch(values, p, contextFor(p)));
      // Los espejos del cliente son una edición `client` (ADR 0004): reconcilia y autodimensiona como updateClient.
      return applyDocumentClientEdit(p, { customization: next.customization as ProjectSimulation['customization'], client: next.client as ProjectSimulation['client'] }, { equipmentCatalog: store().equipmentCatalog });
    });
    if (!ok) throw new Error('La propuesta no admite cambios.');
    const after = store().projects.find((p) => p.id === current.id)!;
    // Si la edición del cliente corrigió las specs, deshacer también las devuelve.
    const fields = ['customization', 'client', ...(after.specs !== current.specs ? ['specs'] : [])];
    return {
      targetId: current.id,
      // La propuesta abierta se mide al aplicar: una confirmación tardía puede ocurrir con otra abierta.
      subject: proposalSubject(current, openProposalId()),
      changes: textRows(values, current, after),
      undo: { before: pickFields(current, fields), fields, afterFingerprint: fingerprint(pickFields(after, fields)) },
    };
  });
}


/** Every word of the query must appear in the key, label or text (accent-insensitive). */
function matchesQuery(query: string | undefined, t: { key: string; label: string; text: string }) {
  const words = foldText(query || '').split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const haystack = foldText(`${t.key} ${t.label} ${t.text}`);
  return words.every((w) => haystack.includes(w));
}

const listTexts: NativeHandler = (args) => {
  const project = findVisibleProject(args.proposalId);
  const texts = listDocumentTexts(project, contextFor(project), args.section ? { section: args.section } : {}).filter((t) => matchesQuery(args.query, t)).map((t) => ({
    // Full text: agents edit by replacing the whole value, so a truncated read would silently drop content.
    key: t.key, label: t.label, section: t.section, text: t.text, isCustomized: t.isCustomized, templatable: t.templatable, format: t.format,
  }));
  return { data: { proposalId: project.id, texts } };
};

const setText: NativeHandler = (args) =>
  textsPlan(args.proposalId, { [args.key]: String(args.text) }, `Texto «${getDocumentTextDefinition(args.key)?.label ?? args.key}»`);

const setTexts: NativeHandler = (args) => {
  const rows = args.texts as { key: string; text: string | null }[];
  if (!rows.length) throw new Error('Indica al menos un texto.');
  const values = Object.fromEntries(rows.map((r) => [r.key, r.text === null ? null : String(r.text)]));
  const labels = Object.keys(values).map((k) => getDocumentTextDefinition(k)?.label ?? k);
  return textsPlan(args.proposalId, values, labels.length === 1 ? `Texto «${labels[0]}»` : `Textos del documento: ${labels.join(', ')}`.slice(0, 150));
};

const resetText: NativeHandler = (args) =>
  textsPlan(args.proposalId, { [args.key]: null }, `Restablecer «${getDocumentTextDefinition(args.key)?.label ?? args.key}»`);

const setLayout: NativeHandler = (args) => {
  const project = requireEditableProject(args.proposalId);
  const visibility = (['hiddenSections', 'visibleSections'] as const).flatMap((list) => {
    if (args[list] && !args[list].every(isDocumentSectionId)) throw new Error(`Sección desconocida en ${list}.`);
    return ((args[list] ?? []) as DocumentSectionId[]).map((id): [DocumentSectionId, boolean] => [id, list === 'visibleSections']);
  });
  if (args.themeId && !PDF_COLOR_THEMES.some((t) => t.id === args.themeId)) throw new Error(`Tema desconocido. Usa: ${PDF_COLOR_THEMES.map((t) => t.id).join(', ')}.`);
  const patch = {
    ...(visibility.length ? { visibility: visibility.map(([id, v]) => `${id}:${v ? 'visible' : 'oculta'}`) } : {}),
    ...(args.themeId ? { themeId: args.themeId } : {}),
    ...(typeof args.showHeadersFooters === 'boolean' ? { showHeadersFooters: args.showHeadersFooters } : {}),
  };
  if (!Object.keys(patch).length) throw new Error('Indica hiddenSections, themeId o showHeadersFooters.');
  return readyProject(`Diseño del documento: ${project.client.name}`,
    Object.entries(patch).map(([k, v]) => ({ label: k, value: Array.isArray(v) ? v.join(', ') || '(ninguna)' : String(v) })),
    () => editProject(args.proposalId, ['customization'], (current) => void store().updateProjectById(current.id, (p) => {
      // withSectionVisible clears conflicting overrides (an explicit "visible" would otherwise win over "hidden").
      let layout = { ...p.customization?.layout } as DocumentLayout;
      for (const [id, visible] of visibility) layout = withSectionVisible(layout, id, visible);
      if (args.themeId) layout.themeId = args.themeId;
      if (typeof args.showHeadersFooters === 'boolean') layout.showHeadersFooters = args.showHeadersFooters;
      return { customization: { ...p.customization, layout } };
    })));
};

const saveToTemplate: NativeHandler = (args) => {
  // Lee la propuesta y escribe la plantilla de la empresa: no la cambia, así que un bloqueo no lo impide.
  const project = requireEditableProject(args.proposalId, 'view');
  if (store().activeProjectId !== project.id) throw new Error('Abre la propuesta (open_proposal) antes de guardar sus textos en la plantilla de la empresa.');
  const keys: string[] = args.keys;
  const unknown = keys.filter((k) => !getDocumentTextDefinition(k));
  if (unknown.length) throw new Error(`Textos desconocidos: ${unknown.join(', ')}.`);
  const clientOnly = keys.filter((k) => !getDocumentTextDefinition(k)!.templatable);
  if (clientOnly.length) throw new Error(`Estos textos son del cliente y no van a la plantilla: ${clientOnly.join(', ')}.`);
  return readyProject('Guardar textos en la plantilla de la empresa', keys.map((k) => ({ label: getDocumentTextDefinition(k)!.label, value: 'Plantilla de la empresa' })), () => {
    const current = requireEditableProject(args.proposalId, 'view');
    if (store().activeProjectId !== current.id) throw new Error('La propuesta ya no está abierta.');
    const result = store().saveDocumentTextsToCompanyTemplate(keys);
    if (!result.saved.length) throw new Error(store().saveFeedbackMessage || 'No se guardó ningún texto en la plantilla.');
    // Company templates are device data outside the proposal: not undoable from the activity log.
    return { targetId: current.id, data: result };
  });
};

export const DOCUMENT_TOOL_HANDLERS: Record<string, NativeHandler> = {
  list_document_texts: listTexts, set_document_text: setText, set_document_texts: setTexts, reset_document_text: resetText,
  set_document_layout: setLayout, save_document_text_to_company_template: saveToTemplate,
};
