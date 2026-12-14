import { PDFPageShell, PDFSectionPill, type PDFPageProps } from '../PDFPageShell';
import React from 'react';
import { PDF_BENEFITS_HOUSE_BASE64 } from '../../../assets/pdfGraphicAssets';
import { DollarSign, Leaf, ShieldCheck, CheckCircle2, TrendingUp, Zap } from 'lucide-react';
import { EditableText } from '../editor/EditableText';

// Cada pilar lleva su color completo en clases literales: Tailwind no ve nombres de clase compuestos.
const PILLARS = [
  { icon: DollarSign, title: 'benefits.pillar1.title', text: 'benefits.pillar1.text', box: 'bg-emerald-50/90 border border-emerald-200/80', badge: 'bg-emerald-600', heading: 'text-emerald-950' },
  { icon: TrendingUp, title: 'benefits.pillar2.title', text: 'benefits.pillar2.text', box: 'bg-blue-50/90 border border-blue-200/80', badge: 'bg-blue-600', heading: 'text-blue-950' },
  { icon: Zap, title: 'benefits.pillar3.title', text: 'benefits.pillar3.text', box: 'bg-amber-50/90 border border-amber-200/80', badge: 'bg-amber-500', heading: 'text-amber-950' },
  { icon: Leaf, title: 'benefits.pillar4.title', text: 'benefits.pillar4.text', box: 'bg-teal-50/90 border border-teal-200/80', badge: 'bg-teal-600', heading: 'text-teal-950' },
];
// El texto del objetivo 3 admite negritas; los demás son texto plano.
const OBJECTIVES = [
  { icon: CheckCircle2, title: 'benefits.objective1.title', text: 'benefits.objective1.text', rich: false },
  { icon: CheckCircle2, title: 'benefits.objective2.title', text: 'benefits.objective2.text', rich: false },
  { icon: ShieldCheck, title: 'benefits.objective3.title', text: 'benefits.objective3.text', rich: true },
  { icon: ShieldCheck, title: 'benefits.objective4.title', text: 'benefits.objective4.text', rich: false },
];
const OBJECTIVE_TEXT = 'text-[10.5px] text-slate-600 leading-relaxed font-medium';

export const PDFSolarBenefitsPage: React.FC<PDFPageProps> = (page) => {
  const { activeTheme } = page;
  return (
    <PDFPageShell {...page} sectionId="benefits">
      <div className="px-10 pt-3 pb-3 flex-1 flex flex-col justify-between text-xs text-slate-800 relative z-10 min-h-0">
        {/* 2. Beneficios de la energía solar */}
        <div className="space-y-2.5">
          <PDFSectionPill k="benefits.heading" color={activeTheme.primary} />

          <div className="rounded-2xl border border-slate-200 overflow-hidden bg-white relative shadow-sm">
            <div className="h-64 w-full relative overflow-hidden">
              <img
                src={PDF_BENEFITS_HOUSE_BASE64}
                alt="Modern luxury home with rooftop solar panels"
                className="w-full h-full object-cover object-center block"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-slate-950/70 via-transparent to-transparent pointer-events-none" />
              <div className="absolute bottom-3.5 left-4 text-white">
                <span className="text-[11px] font-black uppercase tracking-wider bg-emerald-600/90 backdrop-blur-xs px-3 py-1.5 rounded-md shadow-xs">
                  <EditableText k="benefits.imageCaption" />
                </span>
              </div>
            </div>

            <div className="p-3.5 bg-white grid grid-cols-4 gap-3 border-t border-slate-100">
              {PILLARS.map(({ icon: Icon, title, text, box, badge, heading }) => (
                <div key={title} className={`p-3 rounded-xl ${box} text-center space-y-1.5 shadow-2xs`}>
                  <div className={`w-7 h-7 rounded-full ${badge} text-white flex items-center justify-center mx-auto shadow-2xs`}>
                    <Icon className="w-4 h-4" />
                  </div>
                  <h5 className={`font-black text-[11px] uppercase tracking-tight ${heading}`}><EditableText k={title} /></h5>
                  <p className="text-[10px] text-slate-600 leading-snug font-medium">
                    <EditableText k={text} />
                  </p>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* 2.1 Objetivos de la Ley 57-07 */}
        <div className="space-y-2.5">
          <PDFSectionPill k="benefits.objectivesHeading" color={activeTheme.primary} />

          <EditableText k="benefits.ley5707Intro" className="text-slate-700 text-[11.5px] leading-relaxed font-medium block whitespace-pre-line" boldClassName="text-slate-950 font-bold" />

          <div className="grid grid-cols-2 gap-3.5">
            {OBJECTIVES.map(({ icon: Icon, title, text, rich }) => (
              <div key={title} className="p-3.5 rounded-2xl border border-slate-200 bg-slate-50/90 flex items-start gap-3 shadow-xs">
                <Icon className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
                <div>
                  <h5 className="font-black text-xs text-slate-900 mb-1"><EditableText k={title} /></h5>
                  {rich
                    ? <EditableText k={text} as="p" className={OBJECTIVE_TEXT} boldClassName="font-bold" />
                    : <p className={OBJECTIVE_TEXT}><EditableText k={text} /></p>}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </PDFPageShell>
  );
};
