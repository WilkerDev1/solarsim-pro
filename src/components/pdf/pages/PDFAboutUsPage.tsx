import { PDFPageShell, PDFSectionPill, type PDFPageProps } from '../PDFPageShell';
import React from 'react';
import { Wrench, Activity, LineChart, Sparkles, Award, Shield, Users } from 'lucide-react';

import { EditableText } from '../editor/EditableText';
import { listItems } from '../editor/listItems';
import { RichText } from '../editor/RichText';

const SERVICES = [
  { icon: Wrench, title: 'aboutUs.service1.title', text: 'aboutUs.service1.text', items: 'aboutUs.service1.items' },
  { icon: Activity, title: 'aboutUs.service2.title', text: 'aboutUs.service2.text', items: 'aboutUs.service2.items' },
  { icon: LineChart, title: 'aboutUs.service3.title', text: 'aboutUs.service3.text', items: 'aboutUs.service3.items' },
  { icon: Sparkles, title: 'aboutUs.service4.title', text: 'aboutUs.service4.text', items: 'aboutUs.service4.items' },
];
const PILLARS = [
  { icon: Award, title: 'aboutUs.pillar1.title', text: 'aboutUs.pillar1.text' },
  { icon: Shield, title: 'aboutUs.pillar2.title', text: 'aboutUs.pillar2.text' },
  { icon: Users, title: 'aboutUs.pillar3.title', text: 'aboutUs.pillar3.text' },
];
const PROSE = { boldClassName: 'text-slate-950 font-bold' };

export const PDFAboutUsPage: React.FC<PDFPageProps> = (page) => {
  const { activeTheme } = page;
  return (
    <PDFPageShell {...page} sectionId="aboutUs">
      <div className="px-10 pt-3 pb-3 flex-1 flex flex-col justify-between text-xs text-slate-800 relative z-10 min-h-0">
        {/* 1. ¿Quiénes somos? */}
        <div className="space-y-1.5">
          <PDFSectionPill k="aboutUs.heading" color={activeTheme.primary} />
          <div className="pt-0.5">
            <EditableText k="aboutUs.intro" className="text-slate-700 text-[11.5px] leading-relaxed text-justify font-medium block whitespace-pre-line" {...PROSE} />
          </div>
        </div>

        {/* Nuestros servicios */}
        <div className="space-y-2.5">
          <div className="text-center">
            <h3 className="text-xs font-black uppercase tracking-wider" style={{ color: activeTheme.primary }}>
              <EditableText k="aboutUs.servicesHeading" />
            </h3>
            <div className="w-16 h-0.5 mx-auto mt-1" style={{ backgroundColor: activeTheme.secondary }} />
          </div>

          <div className="grid grid-cols-4 gap-3">
            {SERVICES.map(({ icon: Icon, title, text, items }) => (
              <div key={title} className="rounded-2xl border border-slate-200 bg-white p-3.5 flex flex-col justify-between shadow-xs hover:border-slate-300">
                <div>
                  <div className="w-8 h-8 rounded-xl flex items-center justify-center text-white mb-2 shadow-2xs" style={{ backgroundColor: activeTheme.primary }}>
                    <Icon className="w-4 h-4" />
                  </div>
                  <h4 className="font-black text-xs uppercase tracking-tight text-slate-900 leading-snug mb-1.5">
                    <EditableText k={title} />
                  </h4>
                  <p className="text-[10px] text-slate-600 leading-normal mb-2.5 font-medium">
                    <EditableText k={text} />
                  </p>
                </div>
                <EditableText k={items} as="ul" className="text-[9px] text-slate-600 space-y-1 border-t border-slate-100 pt-2 font-medium">
                  {(value) => listItems(value).map((item, idx) => <li key={idx}>• <RichText text={item} /></li>)}
                </EditableText>
              </div>
            ))}
          </div>
        </div>

        {/* Transición y 1.1 ¿Por qué elegirnos? */}
        <div className="space-y-2.5">
          <EditableText k="aboutUs.transition" className="text-slate-700 text-[11.5px] leading-relaxed text-left font-medium block whitespace-pre-line" {...PROSE} />

          <div className="space-y-2">
            <PDFSectionPill k="aboutUs.whyHeading" color={activeTheme.primary} />
            <EditableText k="aboutUs.whyChooseUs" className="text-slate-700 text-[11.5px] leading-relaxed font-medium block whitespace-pre-line pt-0.5" {...PROSE} />

            <div className="grid grid-cols-3 gap-3 pt-1">
              {PILLARS.map(({ icon: Icon, title, text }) => (
                <div key={title} className="p-3.5 rounded-2xl border border-slate-200 bg-slate-50/90 space-y-1.5 shadow-xs">
                  <div className="flex items-center gap-2">
                    <Icon className="w-4.5 h-4.5 text-emerald-600 shrink-0" />
                    <h5 className="font-extrabold text-xs text-slate-900"><EditableText k={title} /></h5>
                  </div>
                  <p className="text-[10px] text-slate-600 leading-relaxed font-medium">
                    <EditableText k={text} />
                  </p>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </PDFPageShell>
  );
};
