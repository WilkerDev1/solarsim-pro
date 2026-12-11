import { cleanClientName } from '../../shared/proposalPresentation';
import { createDocumentTextContext, issuerDisplayName, resolveDocumentText, type DocumentTextContext } from '../../shared/documentTexts';
import { DEFAULT_LOCAL_COMPANY } from '../types/companyProfile';
import { ELECTSUN_BRAND_COMPANY, followingFactoryPlaceholder, isFactoryDocumentCopy, isFactoryNamedCompany, isUnconfiguredFactoryCompany } from '../features/brand/electsunBrand';
import type { CompanyProfile, FinancialSummaryResult, ProjectSimulation } from '../types';
import type { EnergyCalculationMode } from '../../shared/applicationFeatures';
import { calculateProjectFinancialSummary } from '../engine/financeEngine';
import { formatProposalDate } from './formatDateUtils';
import { mainModelPhrase } from '../../shared/documentTexts/equipmentPhrases';
import { equipmentTotals, readEquipment } from '../../shared/equipment';
import { resolveGridConnection } from '../../shared/gridConnection';
import { resolveGeneratorCostPerKWh, storedSupplyAlternative } from '../../shared/offGridSupply';
import { resolveAssumptions } from '../../shared/assumptions';

type SummaryFields = Pick<FinancialSummaryResult, 'annualConsumptionKWh' | 'annualProductionKWh' | 'systemCapacityKWp' | 'energyCoveragePct'>;

/**
 * Membrete emisor de una propuesta guardada. Si el suyo no está en este equipo, o es el local de fábrica con un nombre
 * sembrado (regla histórica), vale el compartido de la organización tal como está guardado. Solo si el local de fábrica
 * está sin configurar con evidencia (`isUnconfiguredFactoryCompany`) y la propuesta guardó su copia sin marca, el emisor lleva la marca de su nombre de marcador
 * y, sin organización, es la marca de fábrica de Electsun (sin sesión, igual que en línea).
 */
export function documentCompany(companies: readonly CompanyProfile[], project: Pick<ProjectSimulation, 'companyProfileId' | 'customization'>): CompanyProfile | undefined {
  const own = companies.find((company) => company.id === project.companyProfileId);
  if (own && !isFactoryNamedCompany(own)) return own;
  const organization = companies.find((company) => company.organizationId);
  // Evidencia doble: el membrete está sin configurar y la propuesta guardó su copia sin marca (o ninguna).
  if (!isUnconfiguredFactoryCompany(own) || !isFactoryDocumentCopy(project.customization)) return organization ?? own;
  return followingFactoryPlaceholder(organization ?? ELECTSUN_BRAND_COMPANY);
}

/** Contexto de los textos dinámicos a partir del proyecto y su resumen financiero. */
export function buildDocumentTextContext(
  project: ProjectSimulation,
  summary: SummaryFields,
  options: { currentDateStr: string; company?: CompanyProfile },
): DocumentTextContext {
  const { specs, client, rates } = project;
  const assumptions = resolveAssumptions(project);
  const clientName = cleanClientName(client.name || 'Cliente');

  // Equipos solo por `shared/equipment`: frases con el modelo principal y «y N modelo(s) más»; totales de todos los grupos.
  const equipment = readEquipment(specs);
  const totals = equipmentTotals(equipment);
  const panel = mainModelPhrase(equipment, 'panel');
  const panelW = panel.main?.powerW || 0;
  const panelModel = (panel.name.toLowerCase().includes('w') || panelW <= 0 ? panel.name : `${panel.name} (${panelW}W)`) + panel.more;
  const inverterUnit = mainModelPhrase(equipment, 'inverter');
  const inverterKW = inverterUnit.main?.powerKW || 0;
  const inverterModel = (inverterUnit.name.toLowerCase().includes('kw') || inverterKW <= 0 ? inverterUnit.name : `${inverterUnit.name} (${inverterKW} kW)`) + inverterUnit.more;
  const batteryUnit = mainModelPhrase(equipment, 'battery');
  const batteryKWh = batteryUnit.main?.capacityKWh || 0;
  const batteryModel = (batteryUnit.name.toLowerCase().includes('kwh') || batteryKWh <= 0 ? batteryUnit.name : `${batteryUnit.name} (${batteryKWh} kWh)`) + batteryUnit.more;

  const inverterCount = totals.inverterCount || 1;
  const batteryCount = totals.batteryCount || 1;
  const panelsSummaryText = `${totals.panelCount} ${panelModel}`;
  const invertersSummaryText = `${inverterCount} ${inverterModel}`;
  const batteriesSummaryText = `${batteryCount} ${batteryModel}`;
  const company = options.company;
  // Propuesta del membrete local de fábrica sin configurar (evidencia: el membrete lo está y la propuesta guardó su copia
  // sin marca): el nombre de marcador («Mi empresa») no es una personalización y sigue al emisor, sin reescribirse.
  const placeholderName = company?.factoryPlaceholderName && project.companyProfileId === DEFAULT_LOCAL_COMPANY.id && isFactoryDocumentCopy(project.customization)
    ? company.factoryPlaceholderName : undefined; // `documentCompany` ya exige esta evidencia; se repite por si el emisor llega de otro lado

  const ctx = createDocumentTextContext({
    clientName,
    clientContactPerson: client.contactPerson || client.company || clientName || '',
    clientPhone: client.contactPhone || '',
    clientEmail: client.contactEmail || '',
    clientProvince: client.province || client.location || '',
    company: company
      ? {
          name: issuerDisplayName(company),
          legalName: company.name,
          slogan: company.slogan,
          footer: company.address,
          phone: company.phone,
          email: company.email,
          rnc: company.rncOrId,
          website: company.website,
          instagram: company.instagram,
          ...(placeholderName ? { placeholderName } : {}),
        }
      : undefined,
    currentDateStr: options.currentDateStr,
    quoteValidityDays: assumptions.quoteValidityDays,
    distributor: client.distributor || rates.distributor || 'EDES',
    tariffCode: rates.tariffCode || '',
    isZeroExport: !!rates.isZeroExport,
    gridConnection: resolveGridConnection(rates),
    // Se lee con resolveSavingsBasis(ctx): con red la alternativa se ignora.
    supplyAlternative: storedSupplyAlternative(rates),
    generatorCostPerKWh: resolveGeneratorCostPerKWh(rates) ?? undefined,
    gridExportFeePct: assumptions.gridExportFeePct,
    netMeteringRegime: assumptions.netMeteringRegime,
    gridUseChargeDOPPerKWh: assumptions.gridUseChargeDOPPerKWh,
    hasBattery: !!specs.hasBattery,
    hasBatteryStorage: totals.batteryNominalKWh > 0,
    annualConsumptionKWh: summary.annualConsumptionKWh,
    annualProductionKWh: summary.annualProductionKWh,
    systemCapacityKWp: summary.systemCapacityKWp,
    energyCoveragePct: summary.energyCoveragePct,
    panelCount: totals.panelCount,
    panelsSummaryText,
    // Con varios modelos el texto sincronizable es el resumen completo (con cantidad); con uno, solo el modelo.
    panelModelText: panel.more ? panelsSummaryText : panelModel,
    inverterCount,
    invertersSummaryText,
    inverterModelText: inverterUnit.more ? invertersSummaryText : inverterModel,
    batteryCount,
    batteryCapacityKWh: totals.batteryNominalKWh,
    batteriesSummaryText,
    batteryModelText: batteryUnit.more ? batteriesSummaryText : batteryModel,
  });
  // El mismo nombre que se imprime como `company.name`: una copia de fábrica o de la razón social sigue al membrete.
  return { ...ctx, companyName: resolveDocumentText('company.name', project, ctx).text || ctx.company?.name || 'electsun' };
}

/** Contexto para un proyecto del store (resumen financiero con el modo de cálculo efectivo). */
export function documentTextContextFor(
  state: { companies: CompanyProfile[]; activeProjectId: string; getFinancialSummary: () => FinancialSummaryResult },
  project: ProjectSimulation,
  calculationMode?: EnergyCalculationMode,
): DocumentTextContext {
  const summary = project.id === state.activeProjectId ? state.getFinancialSummary() : calculateProjectFinancialSummary(project, calculationMode);
  return buildDocumentTextContext(project, summary, {
    currentDateStr: formatProposalDate(project.client?.quoteDate || project.customization?.quoteDate),
    company: documentCompany(state.companies, project),
  });
}
