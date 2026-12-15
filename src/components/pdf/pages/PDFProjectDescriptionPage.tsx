import { PDFPageShell, type PDFPageProps } from '../PDFPageShell';
import React from 'react';
import { FileText, ShieldAlert, Sparkles, Zap, BatteryCharging, Sun } from 'lucide-react';

import { EditableText } from '../editor/EditableText';
import { OptionalTextRow } from '../editor/OptionalTextRow';
import { calculateTotalBatteryCapacityKWh } from '../../../utils/equipmentSpecsUtils';

/** Indicador rápido del proyecto: icono en insignia, etiqueta editable y valor. */
const Metric: React.FC<{ k: string; icon: React.ReactNode; badge?: string; badgeStyle?: React.CSSProperties; box?: string; label?: string; value?: string; children: React.ReactNode }> = ({
  k, icon, badge = '', badgeStyle, box = 'border-slate-200 bg-slate-50/90', label = 'text-slate-400', value = 'text-slate-900', children,
}) => (
  <div className={`p-3 rounded-2xl border ${box} flex items-center gap-2.5 shadow-xs`}>
    <div className={`w-8 h-8 rounded-xl flex items-center justify-center ${badge ? `${badge} ` : ''}text-white shadow-2xs shrink-0`} style={badgeStyle}>{icon}</div>
    <div>
      <span className={`text-[9.5px] uppercase font-black ${label} block`}><EditableText k={k} /></span>
      <span className={`text-sm font-black font-mono ${value} block`}>{children}</span>
    </div>
  </div>
);

const PDFProjectDescriptionPageView: React.FC<PDFPageProps> = (page) => {
  const { project, summary, activeTheme } = page;
  const totalBESSKWh = calculateTotalBatteryCapacityKWh(project.specs);
  const hasStorage = Boolean(project.specs.hasBattery) && totalBESSKWh > 0;

  return (
    <PDFPageShell {...page} sectionId="projectDescription">

      {/* Body */}
      <div className="px-10 pt-3.5 pb-3 flex-1 flex flex-col justify-between text-xs text-slate-800 relative z-10 min-h-0">
        {/* Top Section: Technical Proposal Narrative */}
        <div className="space-y-3">
          <div className="flex items-center gap-2.5 border-b pb-2.5" style={{ borderColor: activeTheme.primary }}>
            <div className="w-7 h-7 rounded-xl flex items-center justify-center text-white shadow-2xs" style={{ backgroundColor: activeTheme.primary }}>
              <FileText className="w-4 h-4" />
            </div>
            <div className="flex-1">
              <h2 className="text-xs font-black uppercase tracking-tight text-slate-900"><EditableText k="projectDescription.heading" /></h2>
              <EditableText k="projectDescription.subtitle" className="text-[10px] text-slate-500 font-semibold block" boldClassName="text-slate-800 font-bold" />
            </div>
          </div>

          <div className="p-4 rounded-2xl border border-slate-200 bg-white shadow-xs space-y-3 leading-relaxed text-justify">
            <EditableText k="projectDescription.paragraph1" className="text-slate-700 text-[11.5px] font-medium block whitespace-pre-line leading-relaxed text-justify" boldClassName="text-slate-950 font-bold" />

            <EditableText k="projectDescription.paragraph2" className="text-slate-700 text-[11.5px] font-medium block whitespace-pre-line leading-relaxed text-justify" boldClassName="text-slate-950 font-bold" />
            <OptionalTextRow k="projectDescription.engineeringScope" editOnly>
              <p className="text-[10px] text-slate-500 font-semibold">Alcance de ingeniería (se inserta en el párrafo 2):</p>
              <EditableText k="projectDescription.engineeringScope" className="text-slate-600 text-[10.5px] block" boldClassName="font-bold" />
            </OptionalTextRow>
          </div>

          {/* Quick Metrics Cards (4 indicators when system has battery, 3 otherwise) */}
          <div className={`grid ${hasStorage ? 'grid-cols-4 gap-2.5' : 'grid-cols-3 gap-3'}`}>
            <Metric k="projectDescription.metric.power" icon={<Zap className="w-4 h-4" />} badgeStyle={{ backgroundColor: activeTheme.primary }}>
              {summary.systemCapacityKWp.toFixed(2)} kWp
            </Metric>
            <Metric k="projectDescription.metric.coverage" icon={<Sparkles className="w-4 h-4" />} badge="bg-sky-600" value="text-sky-700">
              {summary.energyCoveragePct.toFixed(1)}% Anual
            </Metric>
            <Metric k="projectDescription.metric.production" icon={<Sun className="w-4 h-4 text-amber-400" />} badge="bg-slate-800">
              {Math.round(summary.annualProductionKWh).toLocaleString()} kWh
            </Metric>
            {hasStorage && (
              <Metric k="projectDescription.metric.storage" icon={<BatteryCharging className="w-4 h-4" />} badge="bg-emerald-600" box="border-emerald-200 bg-emerald-50/90" label="text-emerald-800" value="text-emerald-950">
                {totalBESSKWh.toFixed(1)} kWh
              </Metric>
            )}
          </div>
        </div>

        {/* Regulatory & Net Metering Callout Box (Yellow Background) */}
        <div className="rounded-2xl border-2 border-amber-300/80 bg-amber-50/80 p-4 shadow-xs space-y-2.5 relative overflow-hidden">
          <div className="flex items-center gap-2 text-amber-950 font-black text-xs uppercase tracking-wider">
            <ShieldAlert className="w-4.5 h-4.5 text-amber-600" />
            <span><EditableText k="projectDescription.regulatoryHeading" /></span>
          </div>

          <div className="space-y-2 text-amber-950/90 text-[11.5px] leading-relaxed text-justify font-medium">
            <EditableText k="projectDescription.regulatoryNote" className="text-amber-950/90 text-[11.5px] leading-relaxed text-justify font-medium block whitespace-pre-line" boldClassName="font-bold text-amber-950" />
          </div>
        </div>
      </div>
    </PDFPageShell>
  );
};

export const PDFProjectDescriptionPage = React.memo(PDFProjectDescriptionPageView); // memo: no se vuelve a pintar si sus props no cambian
