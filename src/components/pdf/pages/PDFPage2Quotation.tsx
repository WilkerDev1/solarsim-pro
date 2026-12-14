import { PDFPageShell, type PDFPageProps } from '../PDFPageShell';
import { getTariffDisplayName } from '../../../../shared/proposalPresentation';
import { supplyPresentation } from '../../../../shared/offGridSupply';
import { visibleQuotationItems } from '../../../../shared/quotationItems';
import React from 'react';
import { ShieldCheck, CheckCircle2, Check } from 'lucide-react';
import { EditableText } from '../editor/EditableText';
import { OptionalTextRow } from '../editor/OptionalTextRow';
import { RichText } from '../editor/RichText';
import { getProjectPanels, getProjectInverters, getProjectBatteries } from '../../../utils/equipmentSpecsUtils';
import { cleanInstallationDesc } from '../../../utils/installationDescription';

const usd = (value: number) => `$${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const CONTACT_TEXT = { className: 'font-medium inline-block text-slate-800', boldClassName: 'font-bold text-slate-950' };

/** Dato de la cabecera (cliente o cotización): etiqueta editable y su valor; `end` lo alinea a la derecha. */
const Field: React.FC<{ label: string; end?: boolean; children: React.ReactNode }> = ({ label, end, children }) => (
  <div className={`flex items-center ${end ? 'justify-end ' : ''}gap-1.5 leading-snug`}>
    <span className="font-bold text-slate-600 shrink-0"><EditableText k={label} /></span>{' '}
    {children}
  </div>
);

/** Fila de la tabla de equipos y materiales. */
const EquipmentRow: React.FC<{ striped: boolean; quantity: React.ReactNode; unit?: React.ReactNode; children: React.ReactNode }> = ({ striped, quantity, unit, children }) => (
  <tr className={striped ? 'bg-slate-50/60' : 'bg-white'}>
    <td className="px-3 py-1 font-medium text-slate-900">{children}</td>
    <td className="px-3 py-1 text-center font-bold font-mono">{quantity}</td>
    <td className="px-3 py-1 text-center text-slate-500 font-normal">{unit ?? <EditableText k="quotation.table.unitValue" />}</td>
  </tr>
);

const Warranty: React.FC<{ label: string; k: string }> = ({ label, k }) => (
  <div className="flex items-center gap-1 leading-snug">
    <EditableText k={label} className="font-bold text-slate-800 shrink-0" />
    <EditableText k={k} className="font-medium inline-block" boldClassName="font-bold text-slate-950" />
  </div>
);

export const PDFPage2Quotation: React.FC<PDFPageProps> = (page) => {
  const { project, summary, activeTheme } = page;
  const supply = supplyPresentation(project.rates);
  // Los ítems ocultos se cobran en los importes pero no se listan como fila.
  const customItems = visibleQuotationItems(project.financials.customItems);
  const { hasBattery } = project.specs;
  const primary = { color: activeTheme.primary };
  const secondary = { color: activeTheme.secondary };
  const heading = (k: string) => (
    <h3 className="px-2.5 py-0.5 text-[10.5px] font-bold text-slate-800 uppercase border-l-4 mb-1" style={{ backgroundColor: '#f1f5f9', borderLeftColor: activeTheme.primary }}>
      <EditableText k={k} />
    </h3>
  );
  const tableHead = (children: React.ReactNode) => (
    <thead className="text-white font-bold text-[9.5px] uppercase" style={{ backgroundColor: activeTheme.primary }}>
      <tr>{children}</tr>
    </thead>
  );

  return (
    <PDFPageShell {...page} sectionId="quotation">
      <div className="px-10 pt-2 pb-2 flex-1 flex flex-col justify-between text-xs text-slate-800 font-sans relative z-10 min-h-0">
        {/* 1. Datos del cliente */}
        <div>
          {heading('quotation.clientHeading')}
          <div className="grid grid-cols-2 gap-4 px-2 text-[10px]">
            <div className="space-y-0.5">
              <Field label="quotation.label.client"><EditableText k="client.name" className="font-bold text-slate-900 inline-block" boldClassName="font-bold text-slate-950" placeholder="Nombre del cliente" /></Field>
              <Field label="quotation.label.contact"><EditableText k="client.contact" {...CONTACT_TEXT} placeholder="(Agregar contacto)" /></Field>
              <Field label="quotation.label.phone"><EditableText k="client.phone" {...CONTACT_TEXT} placeholder="(Agregar teléfono)" /></Field>
              <OptionalTextRow k="client.email">
                <Field label="quotation.label.email"><EditableText k="client.email" {...CONTACT_TEXT} placeholder="(Agregar correo)" /></Field>
              </OptionalTextRow>
              <Field label="quotation.label.address"><EditableText k="client.address" {...CONTACT_TEXT} /></Field>
            </div>
            <div className="space-y-0.5 text-right">
              <Field end label="quotation.label.number"><EditableText k="quote.number" className="font-bold font-mono text-slate-900 inline-block" boldClassName="font-bold font-mono text-slate-950" /></Field>
              <Field end label="quotation.label.date"><EditableText k="quote.date" className="font-semibold text-slate-800 inline-block" boldClassName="font-semibold text-slate-900" /></Field>
              <Field end label="quotation.label.validity"><EditableText k="quote.validityDays" className="font-bold text-slate-900 inline-block">{(days) => `${days} Días`}</EditableText></Field>
            </div>
          </div>
        </div>

        {/* 2. Especificaciones del sistema */}
        <div>
          {heading('quotation.specsHeading')}
          <div className="grid grid-cols-2 gap-4 bg-slate-50/60 p-2 rounded-lg border border-slate-200 text-[10px]">
            <div className="space-y-0.5">
              <div>
                <span className="font-bold text-slate-700"><EditableText k="quotation.label.power" /></span>{' '}
                <span className="font-bold text-slate-900">{summary.systemCapacityKWp.toFixed(2)} kWp</span>
              </div>
              <div>
                <EditableText k="quotation.label.installType" className="font-bold text-slate-700" /> <EditableText k="quotation.installTypeValue" />
              </div>
            </div>
            <div className="space-y-0.5 text-right">
              <div>
                <span className="font-bold text-slate-700"><EditableText k="quotation.label.monthlyConsumption" /></span>{' '}
                <span className="font-bold text-slate-900">{Math.round(summary.annualConsumptionKWh / 12).toLocaleString()} kWh</span>
              </div>
              <div>
                <span className="font-bold text-slate-700"><EditableText k="quotation.label.tariff" /></span>{' '}
                <span className="font-bold" style={primary} data-supply={supply.kind}>
                  {/* Sistema aislado con generador o sin comparación: no se nombra la distribuidora ni su tarifa. */}
                  {supply.kind === 'no_grid' ? <EditableText k="quotation.supply.noGrid" />
                    : supply.kind === 'generator' ? <><EditableText k="quotation.supply.generator" />{' • '}{supply.costPerKWh === null ? <EditableText k="quotation.supply.generatorPending" /> : `US$ ${supply.costPerKWh.toFixed(3)}/kWh`}</>
                    : <>{project.client.distributor || project.rates.distributor || 'EDES'} • {getTariffDisplayName(project.client.distributor || project.rates.distributor, project.rates.tariffCode)}</>}
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* 3. Equipos y materiales: las filas alternan fondo siguiendo el orden paneles, inversores, baterías, instalación y extras */}
        <div>
          {heading('quotation.equipmentHeading')}
          <div className="border border-slate-200 rounded-lg overflow-hidden">
            <table className="w-full text-left border-collapse">
              {tableHead(<>
                <th className="px-3 py-1"><EditableText k="quotation.table.description" /></th>
                <th className="px-3 py-1 text-center w-20"><EditableText k="quotation.table.quantity" /></th>
                <th className="px-3 py-1 text-center w-20"><EditableText k="quotation.table.unit" /></th>
              </>)}
              <tbody className="divide-y divide-slate-200 text-[10px] text-slate-800 font-semibold">
                {getProjectPanels(project.specs).map((p, idx) => (
                  <EquipmentRow key={p.id || `panel-${idx}`} striped={idx % 2 !== 0} quantity={p.count}>{p.brandModel || `Módulos Monocristalinos Tier-1 (${p.powerW}W)`}</EquipmentRow>
                ))}
                {getProjectInverters(project.specs).map((inv, idx) => (
                  <EquipmentRow key={inv.id || `inv-${idx}`} striped={idx % 2 === 0} quantity={inv.count || 1}>{inv.brandModel || 'Inversor Solar On-Grid / Híbrido'}</EquipmentRow>
                ))}
                {hasBattery && getProjectBatteries(project.specs).map((bat, idx) => (
                  <EquipmentRow key={bat.id || `bat-${idx}`} striped={idx % 2 !== 0} quantity={bat.count || 1}>{bat.brandModel || 'Banco de Baterías de Litio'}</EquipmentRow>
                ))}
                <EquipmentRow striped={Boolean(hasBattery)} quantity={1}>{cleanInstallationDesc(project.specs.installationServicesDesc)}</EquipmentRow>
                {customItems.map((cItem, cIdx) => (
                  <EquipmentRow key={cItem.id || cIdx} striped={(cIdx + (hasBattery ? 1 : 0)) % 2 === 0} quantity={cItem.quantity || 1} unit={cItem.unit || 'UD'}>
                    {cItem.description || `Ítem Adicional #${cIdx + 1}`}
                  </EquipmentRow>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* 4. Desglose financiero de precios */}
        <div className="flex justify-end">
          <div className="w-[380px] bg-slate-50/90 border border-slate-200 rounded-lg p-2 space-y-1 text-[10px]">
            <EditableText k="quotation.totals.currencyNote" as="div" className="block text-right text-[8.5px] font-medium text-slate-400 leading-none" />
            <div className="flex justify-between text-slate-900 bg-slate-200/80 px-2 py-0.5 rounded font-bold">
              <span><EditableText k="quotation.totals.total" /></span>
              <span className="font-mono">{usd(summary.listGrossInvestmentUSD + (project.financials.applyITBISExemption ? summary.itbisSavedUSD : 0))}</span>
            </div>
            <div className="flex justify-between font-bold" style={secondary}>
              <span><EditableText k="quotation.totals.itbis" /></span>
              <span className="font-mono">{usd(summary.itbisSavedUSD)}</span>
            </div>
            {(summary.totalDiscountUSD || 0) > 0 && (
              <div className="flex justify-between text-rose-600 bg-rose-50/80 px-2 py-0.5 rounded font-bold border border-rose-200/70">
                <span className="flex items-center gap-1">
                  DESCUENTO :
                  {summary.equipmentDiscountUSD ? (
                    <span className="text-[9px] font-normal text-amber-700">(Equipos Ley 57-07)</span>
                  ) : null}
                </span>
                <span className="font-mono">-{usd(summary.totalDiscountUSD || 0)}</span>
              </div>
            )}
            <div className="flex justify-between bg-emerald-100 text-emerald-900 border border-emerald-200 px-2 py-0.5 rounded font-bold">
              <span><EditableText k="quotation.totals.totalLey" /></span>
              <span className="font-mono">{usd(summary.grossInvestmentUSD)}</span>
            </div>
            <div className="flex justify-between text-slate-800 pt-0.5 border-t border-slate-300">
              <span className="font-bold"><EditableText k="quotation.totals.pricePerWatt" /></span>
              <span className="font-bold font-mono" style={primary}>
                ${(summary.salePricePerWattUSD ?? (summary.systemCapacityKWp > 0 ? summary.grossInvestmentUSD / (summary.systemCapacityKWp * 1000) : 0)).toFixed(2)}
              </span>
            </div>
          </div>
        </div>

        {/* 5. Incentivos de la Ley 57-07: el crédito del 40 % en tres cuotas anuales */}
        <div>
          {heading('quotation.incentivesHeading')}
          <div className="border border-slate-200 rounded-lg overflow-hidden">
            <table className="w-full text-left border-collapse">
              {tableHead(<>
                <th className="px-3 py-1"><EditableText k="quotation.incentives.concept" /></th>
                <th className="px-3 py-1 text-right"><EditableText k="quotation.incentives.value" /></th>
                <th className="px-3 py-1 text-right w-20">%</th>
              </>)}
              <tbody className="divide-y divide-slate-200 text-[10px] text-slate-800 font-semibold">
                <tr className="bg-white font-bold">
                  <td className="px-3 py-1"><EditableText k="quotation.incentives.equipment" /></td>
                  <td className="px-3 py-1 text-right font-mono">{usd(summary.equipmentPortionUSD || summary.grossInvestmentUSD)}</td>
                  <td className="px-3 py-1 text-right font-mono">100%</td>
                </tr>
                {['quotation.incentives.year1', 'quotation.incentives.year2', 'quotation.incentives.year3'].map((k, idx) => (
                  <tr key={k} className={idx % 2 === 0 ? 'bg-slate-50/60' : 'bg-white'}>
                    <td className="px-3 py-1"><EditableText k={k} /></td>
                    <td className="px-3 py-1 text-right font-mono font-bold" style={secondary}>{usd(summary.ley5707CreditUSD / 3)}</td>
                    <td className="px-3 py-1 text-right font-mono" style={secondary}>13.33%</td>
                  </tr>
                ))}
                <tr className={`font-bold ${activeTheme.accentLightBg}`} style={primary}>
                  <td className="px-3 py-1"><EditableText k="quotation.incentives.total" /></td>
                  <td className="px-3 py-1 text-right font-mono" style={primary}>{usd(summary.ley5707CreditUSD)}</td>
                  <td className="px-3 py-1 text-right font-mono" style={primary}>40.00%</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        {/* 6. Garantías y gestiones incluidas */}
        <div className="grid grid-cols-2 gap-3">
          <div className="bg-slate-50 border border-slate-200 rounded-lg p-2 space-y-0.5 text-[10px]">
            <h4 className="font-bold border-b border-slate-200 pb-0.5 mb-0.5 uppercase tracking-wider flex items-center gap-1.5" style={primary}>
              <ShieldCheck className="w-3.5 h-3.5" /> <EditableText k="quotation.warrantiesHeading" />
            </h4>
            <Warranty label="quotation.warranty.panelLabel" k="quotation.warranty.panel" />
            <Warranty label="quotation.warranty.inverterLabel" k="quotation.warranty.inverter" />
            {hasBattery && <Warranty label="quotation.warranty.batteryLabel" k="quotation.warranty.battery" />}
            <Warranty label="quotation.warranty.workmanshipLabel" k="quotation.warranty.workmanship" />
          </div>

          <div className="bg-slate-50 border border-slate-200 rounded-lg p-2 space-y-0.5 text-[10px]">
            <h4 className="font-bold border-b border-slate-200 pb-0.5 mb-0.5 uppercase tracking-wider flex items-center gap-1.5" style={primary}>
              <CheckCircle2 className="w-3.5 h-3.5" style={primary} /> <EditableText k="quotation.servicesHeading" />
            </h4>
            <EditableText k="quotation.servicesIncluded" as="div" className="space-y-0.5 block">
              {(text) => text
                .split(/[,;\n]/)
                .map((item) => item.replace(/^\s*[-•]\s*/, '').trim())
                .filter(Boolean)
                .map((item, idx) => (
                  <div key={idx} className="flex items-start gap-1.5 leading-snug">
                    <Check className="w-3 h-3 text-emerald-600 shrink-0 mt-0.5" />
                    <span className="font-medium text-slate-700"><RichText text={item} /></span>
                  </div>
                ))}
            </EditableText>
          </div>
        </div>

        {/* 7. Nota legal */}
        <div className="text-center text-[9px] text-slate-500 font-semibold italic pt-0.5">
          <EditableText k="quotation.validityNote" className="text-center text-[9px] text-slate-500 font-semibold italic block" boldClassName="font-bold text-slate-700" />
          <div className="mt-0.5 flex items-center justify-center gap-3 not-italic">
            <EditableText k="company.name" className="font-bold" />
            <OptionalTextRow k="quotation.issuerLegalName"><EditableText k="quotation.issuerLegalName" placeholder="Razón social" /></OptionalTextRow>
            <OptionalTextRow k="company.rnc"><span><EditableText k="quotation.issuerRncLabel" /> <EditableText k="company.rnc" /></span></OptionalTextRow>
            <OptionalTextRow k="company.email"><EditableText k="company.email" /></OptionalTextRow>
          </div>
        </div>
      </div>
    </PDFPageShell>
  );
};
