/**
 * Cobertura objetivo y cobertura real de una propuesta, con su nombre. Pura.
 * - Objetivo (`rates.targetCoveragePct`): una entrada del dimensionado, lo que se pide.
 * - Real (`energyCoveragePct` del motor): producción / consumo con los paneles que hay, lo que recibe el cliente.
 * Los paneles son enteros y se pueden poner a mano: casi nunca coinciden, y no es un error que haya que corregir.
 *
 * Con paneles puestos a mano, pedir otra cobertura escribe el objetivo y NO toca los paneles: `coverageStatus` da entonces la
 * cantidad y la cobertura real exactas que daría ajustarlos, y la única pregunta que hay que hacer.
 */
import type { ProjectSimulation } from '../types';
import { editEquipment, migrateLegacySpecs } from '../../shared/equipment';
import { resolveAssumption } from '../../shared/assumptions';
import type { IntentContext } from './editIntents';
import { engineResults } from './proposalSnapshot';
import { proposeSystemSizing } from './proposalOperations';

export interface CoverageStatus {
  targetCoveragePct: number;
  /** La que calcula el motor; `null` si la propuesta está incompleta (sin cifras). */
  realCoveragePct: number | null;
  panelCount: number;
  panelsSetByHand: boolean;
  /** Solo con paneles a mano que no son los del objetivo: qué daría ajustarlos. */
  ifPanelsResized?: { panelCount: number; realCoveragePct: number | null };
  /** La pregunta que hay que hacer, ya redactada. */
  question?: string;
  /** Se pidió otra cobertura y los paneles a mano ya son los de ese objetivo: no hay nada que preguntar. */
  note?: string;
}

const pct = (value: number) => `${value.toLocaleString('es-DO', { maximumFractionDigits: 1 })} %`;
const panelTotal = (project: ProjectSimulation) => (migrateLegacySpecs(project.specs).panels ?? []).reduce((sum, g) => sum + (g.count ?? 0), 0);
const plural = (count: number) => `${count} ${count === 1 ? 'panel' : 'paneles'}`;

const fold = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
/**
 * ¿Pidió el usuario ajustar los paneles? Lo nombra en su mensaje, o contesta a la pregunta de `coverageStatus` sin pedir otra
 * cobertura (repetir la ofrecida es aceptarla). Ante la duda, no: se escribe el objetivo y se le pregunta.
 */
export function asksPanelResize(userText: string, previousReply = ''): boolean {
  const text = fold(userText);
  if (/panel|modulo|placa|ajust|dimension|recalcul|acomod/.test(text)) return true;
  const offered = (fold(previousReply).match(/¿[^?]*\?/g) ?? []).some((q) => /panel/.test(q) || /ajust/.test(q));
  if (!offered || !/cobertura|cubr/.test(text)) return offered;
  // «Sí, para cubrir el 90 %» acepta lo ofrecido; otra cifra o un matiz («sí, pero al 80») pide otra cosa.
  const numbers = (value: string): string[] => value.replace(/(\d),(?=\d)/g, '$1.').match(/\d+(?:\.\d+)?/g) ?? [];
  const known = numbers(previousReply);
  return /^\W*(?:si|ok|okay|dale|claro|perfecto|de acuerdo|hazlo)\b/.test(text)
    && !/\b(?:no|pero|mejor|otra|mas|menos|sub\w*|baj\w*|aument\w*|reduc\w*)\b/.test(text)
    && numbers(text).every((n) => known.includes(n));
}

/** `ask`: se acaba de pedir una cobertura sin decir cuántos paneles; solo entonces lleva la pregunta. */
export function coverageStatus(project: ProjectSimulation, ctx: IntentContext, ask = false): CoverageStatus {
  const real = (p: ProjectSimulation) => { const r = engineResults(p, ctx.calculationMode); return r.complete ? Math.round(r.metrics.energyCoveragePct * 10) / 10 : null; };
  const panelCount = panelTotal(project);
  const status: CoverageStatus = {
    targetCoveragePct: resolveAssumption('targetCoveragePct', project.rates?.targetCoveragePct), realCoveragePct: real(project), panelCount,
    panelsSetByHand: !project.specs.autoCalculatePanels,
  };
  if (!status.panelsSetByHand) return status;
  const sized = proposeSystemSizing(project, ctx, { includeBatteries: false });
  if (!sized.ok) return status;
  if (sized.sizing.panels.count === sized.sizing.panels.currentCount)
    return ask ? { ...status, note: `Los ${plural(panelCount)} ya son los que pide ese objetivo: no hay nada que ajustar, no preguntes.` } : status;
  const resized = { ...project, specs: editEquipment(migrateLegacySpecs(project.specs), 'panel', { type: 'update', index: 0, patch: { count: sized.sizing.panels.count } }) };
  const offer = { panelCount: panelTotal(resized), realCoveragePct: real(resized) };
  const today = status.realCoveragePct === null ? '' : ` y la cobertura real es ${pct(status.realCoveragePct)}`;
  return {
    ...status, ifPanelsResized: offer,
    ...(ask ? { question: `Objetivo ${pct(status.targetCoveragePct)}; siguen los ${plural(panelCount)}${today}. ¿Los ajusto a ${plural(offer.panelCount)}${offer.realCoveragePct === null ? '' : ` (cobertura real ${pct(offer.realCoveragePct)})`}?` } : {}),
  };
}
