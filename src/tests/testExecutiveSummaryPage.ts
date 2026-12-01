import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PDFExecutiveSummaryPage } from '../components/pdf/pages/PDFExecutiveSummaryPage';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { calculateProjectFinancialSummary } from '../engine/financeEngine';
import { PDF_COLOR_THEMES } from '../constants/pdfThemes';

// "Base computable deducible" is the engine's Ley 57-07 equipment base over the gross investment.
const theme = (Array.isArray(PDF_COLOR_THEMES) ? PDF_COLOR_THEMES[0] : Object.values(PDF_COLOR_THEMES)[0]) as any;
for (const applyLey5707 of [true, false]) {
  const project = { ...structuredClone(BENCHMARK_PROJECT), financials: { ...BENCHMARK_PROJECT.financials, applyLey5707 } };
  const summary = calculateProjectFinancialSummary(project);
  const html = renderToStaticMarkup(React.createElement(PDFExecutiveSummaryPage, { project, summary, activeTheme: theme, showHeadersFooters: true, currentDateStr: 'hoy', pageNum: 3, totalPages: 11 }));
  const shown = Number(html.match(/Porcentaje Equipos[\s\S]*?>(\d+)%</)?.[1]); // la etiqueta es un texto editable
  const expected = Math.round((summary.equipmentPortionUSD / summary.grossInvestmentUSD) * 100);
  assert.equal(shown, expected, `Ley 57-07 ${applyLey5707 ? 'activa' : 'inactiva'}: base computable ${expected}% (mostrado ${shown}%)`);
  // Diseño mínimo: «SÍ»/«NO» sin explicación. Fila 05: en grande el total con el descuento de ITBIS; en pequeño, la
  // neta tras el beneficio Ley 57-07 (solo si aplica).
  assert.ok(html.includes(applyLey5707 ? '>SÍ<' : '>NO<'), 'aplica a la ley: SÍ/NO');
  assert.ok(!/ELEGIBLE|Exención ITBIS|Base computable|Deducción directa|Vida útil|% libre/.test(html), 'sin subtítulos explicativos');
  const money = (v: number) => v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  assert.ok(html.includes(`$${money(summary.grossInvestmentUSD)}</span><span class="text-lg`), `fila 05: total con descuento ITBIS $${money(summary.grossInvestmentUSD)}`);
  assert.equal(/Neta tras/.test(html), applyLey5707, 'fila 05: nota de la neta tras Ley 57-07 solo si aplica');
  if (applyLey5707) assert.ok(html.includes(`$${money(summary.netInvestmentUSD)} Neta tras`), 'fila 05: neta tras el beneficio');
  assert.ok(/Recuperación · 0–/.test(html) && /Ganancia · [\d.,]+–25 años/.test(html), 'barra de retorno con rangos de años');
}

// Tipo de instalación según la conexión y las baterías.
const rendered = (rates: Record<string, unknown>, hasBattery: boolean) => {
  const project = structuredClone(BENCHMARK_PROJECT) as any;
  project.rates = { ...project.rates, ...rates };
  project.specs = { ...project.specs, hasBattery };
  const summary = calculateProjectFinancialSummary(project);
  return renderToStaticMarkup(React.createElement(PDFExecutiveSummaryPage, { project, summary, activeTheme: theme, showHeadersFooters: true, currentDateStr: 'hoy', pageNum: 3, totalPages: 11 }));
};
const installType = (html: string) => html.match(/Tipo de Instalación[\s\S]*?font-mono[^>]*>([^<]+)</)?.[1];
assert.equal(installType(rendered({ gridConnection: 'grid_export', isZeroExport: false }, false)), 'Interconectado');
assert.equal(installType(rendered({ gridConnection: 'zero_export', isZeroExport: true }, false)), 'Inyección Cero');
assert.equal(installType(rendered({ gridConnection: 'off_grid', isZeroExport: true }, false)), 'Aislado');
console.log('Executive summary: installation type by grid connection, minimal cards, net investment and payback ranges.');
console.log('Executive summary shows the engine equipment base share.');
