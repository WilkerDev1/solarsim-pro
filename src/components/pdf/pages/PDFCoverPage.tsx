import React from 'react';
import { describePanelConfiguration, equipmentTotals, readEquipment, uniformPanelWatts } from '../../../../shared/equipment';
import { cleanClientName } from '../../../../shared/proposalPresentation';
import { ProjectSimulation, FinancialSummaryResult } from '../../../types';
import { PDFColorTheme } from '../../../constants/pdfThemes';
import { Phone, MapPin, Globe, Instagram, MapPinned } from 'lucide-react';
import { documentLogo } from '../../../utils/documentLogo';
import { PDF_COVER_HERO_BASE64 } from '../../../assets/pdfGraphicAssets';
import { DEFAULT_DOCUMENT_CUSTOMIZATION } from '../../../constants/defaultDocumentCustomization';
import { CompanyLogoImage } from '../CompanyLogoImage';
import { EditableText } from '../editor/EditableText';
import { coverAddressLines, useDocumentFont } from '../footerAddress';
import { EnsureDocumentEditor, useDocumentEditor } from '../editor/DocumentEditorContext';

interface PDFCoverPageProps {
  project: ProjectSimulation;
  summary: FinancialSummaryResult;
  activeTheme: PDFColorTheme;
  currentDateStr: string;
}

/** Primer tramo de la dirección, en una línea o, si no cabe junto al contacto, en dos (`footerAddress.ts`). */
const CoverAddress: React.FC = () => {
  const { resolve } = useDocumentEditor();
  const text = (key: string) => resolve(key).text;
  useDocumentFont();
  const lines = coverAddressLines(text('company.footer'), [text('company.phone'), text('company.website'), `@${text('company.instagram')}`]);
  const fits = lines.length === 1;
  // Dos líneas van 4 px más arriba: html2canvas baja el texto y la segunda tocaría la banda de color.
  return (
    <EditableText k="company.footer" className={`font-bold text-slate-800 text-[11px] whitespace-nowrap ${fits ? 'leading-none' : 'block relative -top-1 leading-[1.15]'}`}>
      {() => (fits ? lines[0] : lines.map((line, index) => <span key={index} data-footer-line className="block">{line}</span>))}
    </EditableText>
  );
};

export const PDFCoverPage: React.FC<PDFCoverPageProps> = ({
  project,
  summary,
  activeTheme,
  currentDateStr,
}) => {
  const cust = project.customization || {};
  const companySlogan = cust.companySlogan ?? DEFAULT_DOCUMENT_CUSTOMIZATION.companySlogan ?? 'El sol a tu favor';
  const rawPhone = cust.companyPhone ?? DEFAULT_DOCUMENT_CUSTOMIZATION.companyPhone ?? '+1 (809) 378-6590';
  const companyPhone = (rawPhone.includes('555-0199') || rawPhone.includes('5550199')) ? '+1 (809) 378-6590' : rawPhone;
  const companyFooterText = cust.companyFooterText ?? DEFAULT_DOCUMENT_CUSTOMIZATION.companyFooterText ?? 'Calle Ercilia Pepín #1, Plaza Toledo, Local 307, Arroyo Manzano, Sto. Dgo. Rep. Dom.';
  const companyWebsite = cust.companyWebsite ?? DEFAULT_DOCUMENT_CUSTOMIZATION.companyWebsite ?? 'electsun.net';
  const companyInstagram = cust.companyInstagram ?? DEFAULT_DOCUMENT_CUSTOMIZATION.companyInstagram ?? 'Electsunrd';

  const coverLogoSrc = documentLogo(cust, 'cover');
  const hasLogoImage = Boolean(coverLogoSrc);

  const rawClientName = project.client.name || 'Centro Médico Hispánico';
  const clientName = cleanClientName(rawClientName).toUpperCase();
  const clientLocation = project.client.province || project.client.location || 'Santo Domingo / Distrito Nacional';
  const coverEquipment = readEquipment(project.specs);
  const uniformWatts = uniformPanelWatts(coverEquipment);
  const panelModelText = uniformWatts !== undefined
    ? `${equipmentTotals(coverEquipment).panelCount} Módulos Tier-1 (${uniformWatts}W)`
    : `Módulos Tier-1 (${describePanelConfiguration(coverEquipment)})`;

  return (
    <EnsureDocumentEditor project={project} summary={summary} currentDateStr={currentDateStr}>
    <div className="pdf-page w-[850px] h-[1202px] min-h-[1202px] max-h-[1202px] bg-white shadow-2xl flex flex-col justify-between shrink-0 relative overflow-hidden font-sans print:shadow-none print:w-full print:min-h-screen">
      {/* 1. Header Overlay (Larger High-Resolution Logo on Top-Right) */}
      <div className="absolute top-0 right-0 w-full flex justify-end p-6 pr-8 z-30 pointer-events-none">
        <div className="flex items-center gap-3 pointer-events-auto">
          {hasLogoImage ? (
            <CompanyLogoImage
              src={coverLogoSrc}
              className="h-20 max-h-[85px] w-auto object-contain drop-shadow-[0_4px_16px_rgba(0,0,0,0.4)]"
            />
          ) : (
            <div className="flex flex-col text-right drop-shadow-md">
              <span
                className="text-4xl font-black tracking-tight uppercase"
                style={{ color: activeTheme.primary }}
              >
                <EditableText k="company.name" />
              </span>
              <span className="text-xs font-bold text-white uppercase tracking-widest">
                <EditableText k="company.slogan" />
              </span>
            </div>
          )}
        </div>
      </div>

      {/* 2. Geometric Hero Section with 100% SVG-compatible Triangles */}
      <div className="relative h-[490px] w-full z-0 overflow-hidden bg-white shrink-0">
        {/* Main Background Image */}
        <div className="absolute inset-0 z-0">
          <img
            src={PDF_COVER_HERO_BASE64}
            alt="Solar rooftop installation at sunset"
            className="w-full h-full object-cover object-center"
          />
          {/* Subtle color blend overlay */}
          <div
            className="absolute inset-0 opacity-20 mix-blend-multiply"
            style={{ backgroundColor: activeTheme.primary }}
          />
          <div className="absolute inset-0 bg-gradient-to-t from-black/50 via-transparent to-black/25" />
        </div>

        {/* Native SVG Polygons for Cross-Platform & html2canvas Reliability */}
        <svg
          className="absolute inset-0 w-full h-full pointer-events-none z-10"
          viewBox="0 0 850 490"
          preserveAspectRatio="none"
        >
          {/* 1. White Diagonal Cutout */}
          <polygon points="340,490 850,318 850,490" fill="#ffffff" />

          {/* 2. Primary Theme Large Geometric Triangle */}
          <polygon
            points="620,490 850,318 850,490"
            fill={activeTheme.primary}
            opacity="0.95"
          />

          {/* 3. Secondary Theme Smaller Corner Triangle */}
          <polygon
            points="710,490 850,410 850,490"
            fill={activeTheme.secondary}
            opacity="0.95"
          />
        </svg>

        {/* Top-Left Project Tag */}
        <div className="absolute top-8 left-10 z-20">
          <div className="flex items-center gap-2.5">
            <div
              className="w-9 h-1 rounded-full shadow-md"
              style={{ backgroundColor: activeTheme.secondary }}
            />
            <span className="text-xs font-black tracking-[0.25em] text-white uppercase drop-shadow-md">
              <EditableText k="cover.tag" />
            </span>
          </div>
        </div>
      </div>

      {/* 3. Main Body Content (Left: Project & Client | Right: Metadata Timeline) */}
      <main className="px-12 pt-6 pb-20 flex-1 flex items-center justify-between relative z-10">
        {/* Left Column: Big Typographic Hierarchy */}
        <div className="w-[58%] space-y-5">
          {/* Small Top Kicker */}
          <div className="flex items-center gap-2.5">
            <div
              className="w-9 h-1 rounded-full"
              style={{ backgroundColor: activeTheme.primary }}
            />
            <span
              className="text-[11px] font-black tracking-[0.2em] uppercase"
              style={{ color: activeTheme.primary }}
            >
              <EditableText k="cover.kicker" />
            </span>
          </div>

          {/* Client Name Main Title & Location with Balanced Spacing */}
          <div>
            <h1 className="text-4xl font-black text-slate-900 leading-[1.1] tracking-tight uppercase break-words">
              {clientName}
            </h1>
            <div className="flex items-center gap-2 text-slate-600 mt-3.5 text-sm font-semibold">
              <MapPin className="w-4 h-4 shrink-0" style={{ color: activeTheme.secondary }} />
              <span className="leading-normal">{clientLocation}</span>
            </div>
          </div>

          {/* Capacity Big Highlight Card */}
          <div className="pt-2">
            <div
              className="inline-flex items-baseline gap-3.5 pb-2.5 border-b-2"
              style={{ borderColor: activeTheme.primary }}
            >
              <span
                className="text-4xl font-black tracking-tight"
                style={{ color: activeTheme.primary }}
              >
                {summary.systemCapacityKWp.toFixed(2)}
              </span>
              <span className="text-xl font-black text-slate-900 tracking-wider">
                <EditableText k="cover.capacityUnit" />
              </span>
              <div className="h-6 w-[1.5px] bg-slate-300 mx-1" />
              <div className="flex flex-col">
                <span className="text-[10px] font-extrabold text-slate-600 uppercase tracking-widest">
                  <EditableText k="cover.capacityLabel1" />
                </span>
                <span className="text-[10px] font-bold text-slate-500 uppercase tracking-widest">
                  <EditableText k="cover.capacityLabel2" />
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Right Column: Sleek Corporate Metadata Timeline */}
        <div className="w-[38%] pl-8 border-l border-slate-200 relative">
          <div className="space-y-4 text-left">
            {/* Project ID */}
            <div className="relative">
              <div
                className="absolute -left-[38px] w-3 h-3 rounded-full top-1 shadow-xs"
                style={{ backgroundColor: activeTheme.primary }}
              ></div>
              <span className="text-[10px] font-extrabold text-slate-400 uppercase tracking-widest block mb-0.5">
                <EditableText k="cover.projectIdLabel" />
              </span>
              <span className="text-base font-black text-slate-900 block tracking-tight">
                {project.client.projectId || 'SP-2024-001'}
              </span>
            </div>

            {/* Fecha Emisión */}
            <div className="relative">
              <div
                className="absolute -left-[38px] w-3 h-3 rounded-full top-1 shadow-xs"
                style={{ backgroundColor: activeTheme.primary }}
              ></div>
              <span className="text-[10px] font-extrabold text-slate-400 uppercase tracking-widest block mb-0.5">
                <EditableText k="cover.dateLabel" />
              </span>
              <EditableText k="quote.date" className="text-base font-black block tracking-tight" style={{ color: activeTheme.primary }} boldClassName="text-base font-black" />
            </div>

            {/* Validez */}
            <div className="relative">
              <div
                className="absolute -left-[38px] w-3 h-3 rounded-full top-1 shadow-xs"
                style={{ backgroundColor: activeTheme.secondary }}
              ></div>
              <span className="text-[10px] font-extrabold text-slate-400 uppercase tracking-widest block mb-0.5">
                <EditableText k="cover.validityLabel" />
              </span>
              <span className="text-base font-black block" style={{ color: activeTheme.secondary }}>
                <EditableText k="quote.validityDays" /> <EditableText k="cover.validityUnit" />
              </span>
            </div>

            {/* Configuración */}
            <div className="relative pt-2.5 border-t border-slate-200">
              <span className="text-[10px] font-extrabold text-slate-400 uppercase tracking-widest block mb-0.5">
                <EditableText k="cover.configurationLabel" />
              </span>
              <span className="text-xs font-bold text-slate-800 block leading-snug">
                {panelModelText}
              </span>
            </div>
          </div>
        </div>
      </main>

      {/* 4. Minimalist Corporate Footer */}
      <footer className="absolute bottom-0 left-0 right-0 w-full px-10 pt-2 pb-3.5 bg-slate-50 border-t border-slate-200 z-30 overflow-hidden box-border h-[48px] flex items-center">
        {/* Subtle Decorative Circle Outline */}
        <div
          className="absolute right-[-40px] bottom-[-40px] w-44 h-44 rounded-full border-[10px] border-slate-200/70 opacity-60 pointer-events-none"
        />

        <div className="flex justify-between items-center w-full relative z-10 text-xs">
          <div className="flex items-center gap-5">
            <div className="flex items-center gap-1.5">
              <div
                className="w-6 h-6 rounded-md text-white flex items-center justify-center shadow-xs shrink-0"
                style={{ backgroundColor: activeTheme.primary }}
              >
                <Phone className="w-3 h-3" />
              </div>
              <EditableText k="company.phone" className="font-bold text-slate-900 text-[11px] whitespace-nowrap leading-none" />
            </div>

            <div className="flex items-center gap-1.5">
              <div
                className="w-6 h-6 rounded-md text-white flex items-center justify-center shadow-xs shrink-0"
                style={{ backgroundColor: activeTheme.primary }}
              >
                <Globe className="w-3 h-3" />
              </div>
              <EditableText k="company.website" className="font-bold text-slate-900 text-[11px] whitespace-nowrap leading-none" />
            </div>

            <div className="flex items-center gap-1.5">
              <div
                className="w-6 h-6 rounded-md text-white flex items-center justify-center shadow-xs shrink-0"
                style={{ backgroundColor: activeTheme.primary }}
              >
                <Instagram className="w-3 h-3" />
              </div>
              <EditableText k="company.instagram" className="font-bold text-slate-900 text-[11px] whitespace-nowrap leading-none">{(handle) => `@${handle}`}</EditableText>
            </div>
          </div>

          <div className="flex items-center gap-1.5 text-slate-700">
            <div
              className="w-6 h-6 rounded-md text-white flex items-center justify-center shadow-xs shrink-0"
              style={{ backgroundColor: activeTheme.secondary }}
            >
              <MapPin className="w-3 h-3" />
            </div>
            <CoverAddress />
          </div>
        </div>

        {/* Bottom Decorative Dual-Tone Colored Bar */}
        <div className="absolute bottom-0 left-0 w-full flex h-2">
          <div className="w-1/3" style={{ backgroundColor: activeTheme.secondary }} />
          <div className="w-2/3" style={{ backgroundColor: activeTheme.primary }} />
        </div>
      </footer>
    </div>
    </EnsureDocumentEditor>
  );
};
