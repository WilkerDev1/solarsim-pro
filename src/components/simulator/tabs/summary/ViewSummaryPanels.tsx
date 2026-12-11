import React from 'react';
import { InfoTip } from '../../params/ui/InfoTip';
import { useShellMode } from '../../../../features/shell/useShellMode';
import type { EnergySummaryView, PriceSummaryView, ReturnStripView, SummaryStat, SystemSummaryView } from './viewSummaries';

/**
 * Resúmenes al pie de las vistas del simulador: un panel blanco plano con borde fino, cifras en mono y un solo acento verde.
 * Solo presentan lo que calcula `viewSummaries.ts`. Son ayuda de pantalla: `data-pdf-chrome` y `print:hidden` los dejan
 * fuera del PDF y de la impresión. Usan las clases de las pestañas (`bg-white`, `slate-*`, `emerald-*`), que el tema oscuro
 * del shell móvil ya reasigna (`mobileViews.css`).
 */

/**
 * En escritorio las pestañas son siempre claras: el ⓘ usa el gris claro aunque la app esté en tema oscuro. El margen
 * inferior (relleno `pb-14` de la envoltura, solo escritorio; un margen no cuenta al final del scroll) deja el último panel de la pestaña libre del botón flotante del asistente.
 */
const LIGHT_TIP_TOKENS = { '--pd-muted': '#52525b', '--pd-text': '#18181b' } as React.CSSProperties;

const Panel: React.FC<{ id: string; label: string; className?: string; children: React.ReactNode }> = ({ id, label, className = '', children }) => {
  const mobile = useShellMode() === 'mobile';
  const section = (
    <section
      aria-label={label}
      data-view-summary={id}
      data-pdf-chrome=""
      style={mobile ? undefined : LIGHT_TIP_TOKENS}
      className={`no-print print:hidden shrink-0 rounded-xl border border-slate-200 bg-white text-[13px] text-slate-900 ${mobile ? 'px-4 py-4' : 'px-6 py-5'} ${className}`}
    >
      {children}
    </section>
  );
  return mobile ? section : <div className="no-print shrink-0 pb-14 print:hidden" data-pdf-chrome="">{section}</div>;
};

const Title: React.FC<{ title: string; tip: string; caption?: string }> = ({ title, tip, caption }) => (
  <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5">
    <div className="flex items-center gap-1">
      <h2 className="m-0 text-sm font-semibold text-slate-900">{title}</h2>
      <InfoTip label={`Cómo se calcula: ${title}`} text={tip} />
    </div>
    {caption && <span className="text-xs text-slate-600">{caption}</span>}
  </div>
);

/** Cifras en fila (escritorio, con separadores finos) o en dos columnas (móvil, sin separadores). */
const StatRow: React.FC<{ stats: SummaryStat[] }> = ({ stats }) => {
  const mobile = useShellMode() === 'mobile';
  return (
    <dl className={`m-0 grid ${mobile ? 'grid-cols-2 gap-x-4 gap-y-3' : 'grid-cols-[repeat(auto-fit,minmax(128px,1fr))] gap-y-3'}`}>
      {stats.map((item) => (
        <div
          key={item.id}
          data-summary-stat={item.id}
          className={`flex min-w-0 flex-col gap-0.5 ${mobile ? '' : 'border-l border-slate-200 px-5 first:border-l-0 first:pl-0'}`}
        >
          <dt className="text-xs text-slate-600">{item.label}</dt>
          <dd
            className={`m-0 font-mono font-semibold [overflow-wrap:anywhere] ${item.tone === 'accent' ? 'text-[22px] leading-7 text-emerald-700' : 'text-lg leading-7 text-slate-900'}`}
          >
            {item.value}
          </dd>
          {item.note && <dd className="m-0 text-xs text-slate-500">{item.note}</dd>}
        </div>
      ))}
    </dl>
  );
};

// ── Energía ──

export const EnergyBillSummary: React.FC<{ view: EnergySummaryView }> = ({ view }) => {
  const mobile = useShellMode() === 'mobile';
  return (
    <Panel id="energia" label="Factura mensual estimada" className={mobile ? 'flex flex-col gap-5' : 'flex flex-wrap items-start gap-x-10 gap-y-5'}>
      <div className={`flex flex-col gap-1.5 ${mobile ? '' : 'shrink-0 grow-0 basis-[280px]'}`}>
        <Title title="Factura mensual estimada" tip={view.tip} />
        <span className="text-xs text-slate-600">Promedio del año</span>
        <div className="mt-2.5 flex flex-wrap items-baseline gap-x-2.5">
          <span className="font-mono text-[15px] font-semibold text-slate-500 line-through" aria-label={`Sin sistema: ${view.before}`}>{view.before}</span>
          <span className="font-mono text-[32px] font-semibold leading-10 tracking-tight text-slate-900" aria-label={`Con sistema: ${view.after}`}>{view.after}</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {view.reductionChip && (
            <span
              data-bill-chip={view.savingsKind}
              className={`rounded px-1.5 py-0.5 font-mono text-xs font-semibold ${view.reduces ? 'bg-emerald-700 text-white' : view.savingsKind === 'pays_more' ? 'border border-rose-200 bg-rose-50 text-rose-600' : 'bg-slate-100 text-slate-700'}`}
            >{view.reductionChip}</span>
          )}
          {view.savingsKind === 'saves' && <span>Ahorra <span className="font-mono font-semibold">{view.savings}</span> al mes</span>}
          {view.savingsKind === 'pays_more' && <span>Paga <span className="font-mono font-semibold">{view.savings}</span> más al mes</span>}
          {view.savingsKind === 'no_change' && <span>Sin cambio en la factura</span>}
        </div>
      </div>

      <div className={`flex min-w-0 flex-col gap-3 ${mobile ? '' : 'min-w-[300px] flex-1'}`}>
        <table className="w-full border-collapse text-[13px]">
          <thead>
            <tr className={`text-[11px] font-semibold uppercase text-slate-600 ${mobile ? 'tracking-[0.04em]' : 'tracking-[0.08em]'}`}>
              <th scope="col" className={`${mobile ? 'w-[40%]' : 'w-[46%]'} border-b border-slate-200 py-1.5 text-left font-semibold`}>Concepto</th>
              <th scope="col" className={`${mobile ? 'w-[30%]' : 'w-[27%]'} whitespace-nowrap border-b border-slate-200 py-1.5 pl-2 text-right font-semibold`}>Sin sistema</th>
              <th scope="col" className={`${mobile ? 'w-[30%]' : 'w-[27%]'} whitespace-nowrap border-b border-slate-200 py-1.5 pl-2 text-right font-semibold`}>Con sistema</th>
            </tr>
          </thead>
          <tbody>
            {view.lines.map((line) => (
              <tr key={line.id} data-bill-line={line.id}>
                <th scope="row" className="border-b border-slate-200 py-1.5 pr-2 text-left font-normal">{line.label}</th>
                <td className="border-b border-slate-200 py-1.5 text-right font-mono font-semibold text-slate-500">{line.before}</td>
                <td className="border-b border-slate-200 py-1.5 text-right font-mono font-semibold">{line.after}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="font-bold">
              <th scope="row" className="pt-2 text-left font-bold">Total al mes (RD$)</th>
              <td className="pt-2 text-right font-mono text-slate-500">{view.totalBefore}</td>
              <td className={`pt-2 text-right font-mono ${view.reduces ? 'text-emerald-700' : ''}`}>{view.totalAfter}</td>
            </tr>
          </tfoot>
        </table>
        {(view.settlement || view.assumptionsTip) && (
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs text-slate-600">
            {view.settlement ? (
              <span data-bill-settlement>Más <span className="font-mono font-semibold text-slate-900">{view.settlement}</span>/mes por liquidación anual del crédito (estimado)</span>
            ) : <span />}
            {view.assumptionsTip && (
              <span data-tariff-unverified className="flex items-center gap-1">
                Supuestos sin verificar
                <InfoTip label="Supuestos sin verificar" text={view.assumptionsTip} />
              </span>
            )}
          </div>
        )}
      </div>
    </Panel>
  );
};

// ── Cotización y equipos ──

export const PriceSystemSummary: React.FC<{ system: SystemSummaryView; price: PriceSummaryView }> = ({ system, price }) => (
  <Panel id="cotizacion" label="Resumen del sistema y del precio" className="flex flex-col gap-4">
    <Title title="Sistema" tip={system.tip} caption={system.caption} />
    <StatRow stats={system.stats} />
    <div className="border-t border-slate-200 pt-4">
      <Title title="Precio" tip={price.tip} caption={price.caption} />
    </div>
    <div data-pricing-mode={price.mode}>
      <StatRow stats={price.stats} />
    </div>
  </Panel>
);

// ── Retorno de inversión ──

export const ReturnSummaryStrip: React.FC<{ view: ReturnStripView }> = ({ view }) => (
  <Panel id="retorno" label="Resumen de la inversión" className="flex flex-col gap-3">
    <Title title="Resumen de la inversión" tip={view.tip} />
    <StatRow stats={view.stats} />
  </Panel>
);
