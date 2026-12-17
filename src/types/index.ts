import type { NetMeteringRegime } from '../../shared/netMetering';
import type { BillingTariff, EnergyRateSource, FixedChargeTierBasis } from '../../shared/tariffBilling';
import type { ExtractedInvoiceData } from './aiInvoice';
import type { LegacyEquipmentFields } from '../../shared/equipment';
import type { GridConnectionMode } from '../../shared/gridConnection';
import type { SupplyAlternative } from '../../shared/offGridSupply';

export interface ClientInfo {
  nic?: string;
  nis?: string;
  rnc?: string;
  contractNumber?: string;
  circuit?: string;
  meterNumber?: string;
  voltagePhase?: string;
  name: string;
  company?: string;
  location: string;
  province: string;
  address?: string; // e.g. "Calle Marginal Triangulo 26 Alma Rosa 2da, Santo Domingo RD."
  solarSourceMode?: 'province' | 'gps'; // Selection mode for solar radiation
  coordinates?: string; // e.g. "18.4861, -69.9312"
  customMonthlyHSP?: number[]; // Dynamic 12-month solar radiation vector from GPS satellite API
  projectId: string;
  distributor?: 'EDEESTE' | 'EDESUR' | 'EDENORTE' | 'CEPM';
  tariffCode?: string;
  contactEmail?: string;
  contactPhone?: string;
  contactPerson?: string; // e.g. "Ing. Juan Pérez" / "Atención a"
  quoteNumber?: string; // e.g. "C-0030"
  quoteValidityDays?: number; // e.g. 7
  quoteDate?: string; // Fecha de emisión/cotización personalizada (ej. "2026-10-02" o "02/10/2026")
}

export interface PanelItemSpec {
  /** `generic`: precio genérico del catálogo sin proveedor (ADR 0006); su copia va en `genericPriceInfo`. */
  priceSource?: 'manual' | 'supplier' | 'generic';
  /** Copia del precio genérico aplicado al elegir el modelo: cambiar el genérico después no reprecia la propuesta. */
  genericPriceInfo?: { priceUSD: number; observedAt: string; observationId: string };
  requestedModel?: string;
  id: string;
  catalogItemId?: string; // ID del equipo del catálogo; se escribe con utils/equipmentGroups.ts
  manualModel?: boolean; // El usuario reescribió a mano un modelo del catálogo: no es un equipo pendiente de sincronizar
  brandModel: string;
  powerW: number;
  count: number;
  unitPriceUSD?: number;
  weightKilos?: number;
  efficiencyPct?: number;
  tempCoeff?: number;
  annualDegradation?: number;
  selectedSupplierInfo?: { supplierName: string; priceUSD: number; updatedAt?: string; supplierPriceId?: string };
}

export interface InverterItemSpec {
  /** `generic`: precio genérico del catálogo sin proveedor (ADR 0006); su copia va en `genericPriceInfo`. */
  priceSource?: 'manual' | 'supplier' | 'generic';
  /** Copia del precio genérico aplicado al elegir el modelo: cambiar el genérico después no reprecia la propuesta. */
  genericPriceInfo?: { priceUSD: number; observedAt: string; observationId: string };
  requestedModel?: string;
  id: string;
  catalogItemId?: string;
  manualModel?: boolean;
  brandModel: string;
  powerKW: number;
  count: number;
  unitPriceUSD?: number;
  weightKilos?: number;
  efficiencyPct?: number;
  selectedSupplierInfo?: { supplierName: string; priceUSD: number; updatedAt?: string; supplierPriceId?: string };
}

export interface BatteryItemSpec {
  /** `generic`: precio genérico del catálogo sin proveedor (ADR 0006); su copia va en `genericPriceInfo`. */
  priceSource?: 'manual' | 'supplier' | 'generic';
  /** Copia del precio genérico aplicado al elegir el modelo: cambiar el genérico después no reprecia la propuesta. */
  genericPriceInfo?: { priceUSD: number; observedAt: string; observationId: string };
  requestedModel?: string;
  id: string;
  catalogItemId?: string;
  manualModel?: boolean;
  brandModel: string;
  capacityKWh: number;
  count: number;
  unitPriceUSD?: number;
  weightKilos?: number;
  dodPct?: number;
  efficiencyPct?: number;
  lifespanYears?: number;
  replacementCostUSD?: number;
  selectedSupplierInfo?: { supplierName: string; priceUSD: number; updatedAt?: string; supplierPriceId?: string };
}

export interface SystemSpecs {
  isDetailed: boolean;
  pricingMode?: 'cost_matrix' | 'direct_watt'; // 'cost_matrix' (default) or 'direct_watt' (manual $/W or $/kW)
  autoCalculatePanels?: boolean;
  /**
   * Base con que el autodimensionado calcula la cantidad de paneles (F2b, ADR 0009; `src/domain/sizing.ts`). Sin el campo
   * (todo lo guardado antes), el consumo real del año: abrir una propuesta guardada calcula lo mismo que antes. Las
   * propuestas nuevas nacen con `peak_month`: el mes de mayor consumo como si fuera el promedio (12 × mes pico).
   */
  sizingBasis?: 'average' | 'peak_month';
  pricePerWattUSD: number;       // USD per Wp e.g. 1.13
  pricePerKWpUSD?: number;       // USD per kWp e.g. 1130.00
  hasBattery: boolean;
  batteryCostUSD?: number;       // Total battery cost in USD
  installationServicesDesc?: string;

  // 🔄 Múltiples Modelos de Equipos (Multi-Equipment Groups)
  panels?: PanelItemSpec[];       // Lista de grupos de paneles con modelos distintos
  inverters?: InverterItemSpec[]; // Lista de grupos de inversores con modelos distintos (ej: 2x 10kW + 2x 5kW)
  batteries?: BatteryItemSpec[]; // Lista de grupos de baterías con modelos distintos

  // Cost & Profit Matrix params matching Excel sheet
  dopExchangeRate?: number;          // RD$ per USD e.g. 60.0
  saleMarginMultiplier?: number;     // Sales Factor e.g. 1.25 (25% margin)
  inverterEfficiencyPct?: number;    // % e.g. 97.5
  installationUnitPriceUSD?: number; // e.g. 170.00 USD per kWp
  directPriceSurplusTarget?: 'margin' | 'labor'; // Where excess direct price goes: profit margin (default) or installation labor
  
  // 🏷️ Auto-costo Inteligente desde Proveedores del Catálogo
  autoSupplierPricing?: boolean;     // Sincronizar automáticamente costos unitarios con el proveedor seleccionado

  // Detailed params
  panelEfficiency: number;      // % e.g. 21.8
  tempCoeff: number;            // %/°C e.g. -0.35
  systemLosses: number;         // % e.g. 25.0
  annualDegradation: number;    // % e.g. 0.5
  batteryNightLoadSharePct?: number;   // % e.g. 50
  batteryLifespanYears?: number;       // e.g. 10
  batteryReplacementCostUSD?: number;  // e.g. 3500 (Optional replacement cost at Year 10)
  daytimeSelfConsumptionRatio?: number; // % e.g. 35 (alias retrocompatible para partición de carga diurna)
  daytimeLoadRatio?: number;            // % de carga diurna (8am-5pm) ej. 35 para residencial, 75 para comercial, 90 para industrial
  loadProfilePreset?: 'residential' | 'commercial' | 'industrial' | 'custom'; // Preset de perfil de consumo
  showSelfConsumptionBreakdown?: boolean; // Default true: Permite alternar entre vista moderna y clásica/legacy sin autoconsumo en tablas y gráficas
}

/**
 * Propuesta tal como se guardaba hasta 2.7.0 (con el espejo de un solo modelo). Solo para LEER datos viejos antes de
 * `migrateLegacySpecs` (hidratación, importación, fixtures de pruebas); `SystemSpecs` ya no declara esos campos.
 */
export type LegacyProjectSpecs = SystemSpecs & LegacyEquipmentFields;

export interface UtilityRates {
  energyCostPerKWh: number;     // USD per kWh e.g. 0.18
  distributor: 'EDEESTE' | 'EDESUR' | 'EDENORTE' | 'CEPM';
  targetCoveragePct: number;    // Target Coverage (%) e.g. 95%
  tariffCode: 'BTS1' | 'BTS2' | 'BTD' | 'BTH' | 'MTD1' | 'MTD2' | 'MTD' | 'MTH' | 'ATD' | string;
  currency: 'USD' | 'DOP';
  usdExchangeRate: number;      // RD$ per USD e.g. 60.0
  gridExportFeePct: number;     // SIE-007-2026-REG fee (e.g. 25%)
  isZeroExport?: boolean;       // Inyección Cero / Antivertido (Zero-Export). Se mantiene coherente con `gridConnection` (true = no exporta)
  /** Tipo de conexión con la red (`shared/gridConnection.ts`); se lee siempre con `resolveGridConnection`. Ausente = se deriva de `isZeroExport`. */
  gridConnection?: GridConnectionMode;
  /** Solo sistemas aislados: con qué se compara el ahorro (`shared/offGridSupply.ts`); se lee con `resolveSupplyAlternative`. Ausente = tarifa de distribuidora. */
  supplyAlternative?: SupplyAlternative;
  /** Costo por kWh del generador (USD/kWh) cuando `supplyAlternative` es `generator`; sin default (`resolveGeneratorCostPerKWh`). */
  generatorCostPerKWh?: number;
  annualEnergyInflationPct: number; // e.g. 3.5%
  /**
   * Régimen de medición neta (`shared/netMetering.ts`). Ausente = `legacy_retention` (retención % de lo exportado):
   * así quedan las propuestas guardadas antes de la fase 2. Las nuevas nacen en `sie007_2026`.
   */
  netMeteringRegime?: NetMeteringRegime;
  /** Cargo por uso de la red SIE-007-2026 en RD$/kWh inyectado (editable). Ausente o no válido = el de fábrica de la distribuidora. */
  gridUseChargeDOPPerKWh?: number;
  /**
   * De dónde salió `energyCostPerKWh` (`shared/tariffBilling.ts`): `reference` (tarifa de la matriz), `invoice` (factura)
   * o `manual` (tecleado). Ausente = escalar, como antes de la fase 3. Lo escribe `applyProjectEdit` y la siembra.
   */
  energyRateSource?: EnergyRateSource;
  /** Fila de la tarifa (bloques y cargo fijo) guardada al fijar el precio de referencia; con ella se factura en SIE-007-2026. */
  billingTariff?: BillingTariff;
  /** Precio de liquidación del crédito anual sobrante (RD$/kWh). Ausente = el de fábrica (no confirmado, 0). */
  annualCreditSettlementDOPPerKWh?: number;
  /** Qué consumo elige el rango del cargo fijo con medición neta (`resolveFixedChargeTierBasis`). Ausente = energía retirada. */
  fixedChargeTierBasis?: FixedChargeTierBasis;
  /**
   * Régimen anterior: liquidar el crédito anual sobrante al 75 % del primer bloque BTS-1 (`legacyAnnualSettlementApplies`).
   * Ausente o false = el excedente se valora a la tarifa tras la retención, como siempre.
   */
  legacyAnnualSettlement?: boolean;
  /** Precio guardado de esa liquidación (RD$/kWh), sembrado al activarla. Ausente = 75 % del primer bloque BTS-1 de fábrica. */
  legacyAnnualSettlementDOPPerKWh?: number;
}

export interface CustomQuotationItem {
  id: string;
  description: string;
  quantity: number;
  unit?: string;           // e.g. 'UD', 'GL', 'M', 'PZA' (Default: 'UD')
  unitPriceUSD: number;
  exonerateITBIS: boolean; // true = Exonerar ITBIS (18%) por Ley 57-07 | false = Cobrar ITBIS (18%) en la cotización final
  applyMargin?: boolean;   // true = Aplica margen comercial del proyecto (ej. 1.40x) | false = Costo directo pass-through (sin margen)
  applyITBIS?: boolean;    // Backwards compatibility alias
  hideInQuotation?: boolean; // true = se cobra y suma en todos los importes, pero no se lista como fila en el desglose de la factura (ausente = visible)
}

export interface CustomQuotationDiscount {
  id: string;
  description: string;                // Motivo / Nota (ej. "Cierre especial", "Descuento en equipos", "Cortesía comercial")
  type: 'fixed' | 'percentage';       // 'fixed' ($) | 'percentage' (%)
  value: number;                      // Monto en USD (ej. 3500) o Porcentaje (ej. 10 para 10%)
  target?: 'general' | 'equipment';   // 'general' (descuento global comercial) vs 'equipment' (reduce base elegible DGII Ley 57-07)
}

export interface FinancialParams {
  applyLey5707: boolean;         // 40% ISR credit over 3 years
  applyITBISExemption: boolean; // 100% ITBIS exoneration
  pricePerWattUSD: number;       // USD per Wp e.g. 1.13
  customCostUSD?: number;        // Direct cost override
  customLey5707CreditUSD?: number; // Explicit override for DGII 40% credit (e.g. 7322.11)
  customITBISSavedUSD?: number;    // Explicit override for ITBIS 18% saved (e.g. 1866.11)
  discountRatePct: number;       // % e.g. 10.0
  projectLifespanYears: number;  // e.g. 25
  co2FactorKgPerKWh: number;     // kg CO2 per kWh e.g. 0.481
  customItems?: CustomQuotationItem[]; // Custom additional items/services with individual ITBIS toggle
  customDiscounts?: CustomQuotationDiscount[]; // Descuentos aplicados al total general
}

export interface CostMatrixItem {
  name: string;
  kilos: number;
  quantity: number;
  unitPriceUSD: number;
  unitPriceDOP: number;
  totalPriceDOP: number;
  totalPriceUSD: number;
  itbisDOP: number;
  itbisUSD: number;
}

export interface CostMatrixSummary {
  dopExchangeRate: number;
  saleMarginMultiplier: number;
  items: CostMatrixItem[];
  precioNetoDOP: number;
  precioNetoUSD: number;
  itbisDOP: number;
  itbisUSD: number;
  totalNetoDOP: number;          // Total Cost DOP
  totalNetoUSD: number;          // Total Cost USD
  porcentajeVentaDOP: number;    // Sale Total DOP
  porcentajeVentaUSD: number;    // Sale Total USD
  precioKilosCostoDOP: number;
  precioKilosCostoUSD: number;   // Cost/kWp USD
  precioKilosVentasDOP: number;
  precioKilosVentasUSD: number;  // Sale/kWp USD
  gananciaDOP: number;           // Net Profit DOP
  gananciaUSD: number;           // Net Profit USD
  marginOnSalePct?: number;      // % Profit Margin on Sales (e.g. 38.65%)
  markupOnCostPct?: number;      // % Markup on Costs (e.g. 63.00%)
  costPerWattUSD: number;        // Cost/W USD (e.g. $0.90)
  /** Costo por W en RD$ (total neto RD$ / W DC). */
  costPerWattDOP: number;
  salePricePerWattUSD: number;   // Total System Sale/W USD (with batteries); en Directo $/W, la inversión bruta / W
  /** Venta por W de las filas de la matriz: la misma venta que «Precio kilos ventas» / 1000 (USD y RD$). */
  salePerWattUSD: number;
  salePerWattDOP: number;
  solarSalePricePerWattUSD?: number; // Solar Only Sale/W USD (e.g. $1.13)
  solarOnlyVentaUSD?: number;    // Solar Only Sale USD
  equipmentCostUSD?: number;     // Equipment Cost USD (Panels + Inverters + Batteries)
  equipmentTotalUSD?: number;    // Equipment Total USD (with ITBIS)
  equipmentVentaUSD?: number;    // Equipment Sale USD (Base for Ley 57-07)
  laborCostUSD?: number;         // Labor Cost USD
  laborTotalUSD?: number;        // Labor Total USD (with ITBIS)
  laborVentaUSD?: number;        // Labor Sale USD
  basePrecioNetoUSD?: number;    // Base Equipment + Labor Net Cost without custom items
  basePrecioNetoDOP?: number;
  baseItbisUSD?: number;
  baseItbisDOP?: number;
  baseTotalNetoUSD?: number;     // Base Total Net Cost with ITBIS without custom items
  baseTotalNetoDOP?: number;
  basePorcentajeVentaUSD?: number; // Base Turnkey Sale Price without custom items
  basePorcentajeVentaDOP?: number;
  baseGananciaUSD?: number;      // Base Gross Profit without custom items
  baseGananciaDOP?: number;
  customItemsNetUSD?: number;    // Subtotal of custom items net price
  customItemsNetDOP?: number;
  customItemsItbisUSD?: number;  // Non-exonerated ITBIS of custom items
  customItemsItbisDOP?: number;
  listPorcentajeVentaUSD?: number; // Precio de venta de lista antes de descuentos
  listPorcentajeVentaDOP?: number;
  totalDiscountUSD?: number;       // Suma de descuentos aplicados
  totalDiscountDOP?: number;
}

export interface MonthlyEnergyResult {
  month: string;
  monthIndex: number;
  days: number;
  hsp: number; // Peak Sun Hours per day
  consumptionKWh: number;
  productionKWh: number;
  solarSelfConsumedKWh: number;
  gridExportedKWh: number;
  netExportCreditKWh: number; // kWh excedentes reconocidos tras peaje de red SIE-007
  retainedExportKWh: number;  // kWh retenidos por distribuidora (peaje SIE-007)
  effectiveSavedKWh: number;  // Total kWh ahorrados/reconocidos (solarSelfConsumedKWh + netExportCreditKWh)
  batteryContributionKWh?: number; // Aporte de baterías BESS al autoconsumo (kWh)
  unservedKWh?: number; // Solo sistemas aislados: consumo que no cubren el sol ni la batería (energía no servida o respaldo externo)
  savingsUSD: number;
  netBillUSD: number;
  originalBillUSD: number;
  /** Cargo por uso de la red SIE-007-2026 del mes (USD). Solo en el régimen `sie007_2026`; ausente en el anterior. */
  gridUseChargeUSD?: number;
  /**
   * Desglose de la factura con sistema cuando el ahorro se valora por bloques (`energyValuationMethod: 'block_billing'`);
   * ausente con el precio escalar. Entonces `originalBillUSD`/`netBillUSD` son las facturas sin y con sistema (con cargo
   * fijo) y `savingsUSD = originalBillUSD − netBillUSD + creditSettlementUSD`.
   */
  tariffBill?: MonthlyTariffBill;
}

export interface MonthlyTariffBill {
  /** Energía retirada de la red (kWh). */
  withdrawnKWh: number;
  /** Consumo neto facturado (kWh). */
  netBilledKWh: number;
  creditInKWh: number;
  creditAppliedKWh: number;
  creditCarriedKWh: number;
  energyChargeUSD: number;
  fixedChargeUSD: number;
  /** Solo diciembre: remanente de crédito liquidado al cierre del año (kWh y USD). */
  creditSettlementKWh?: number;
  creditSettlementUSD?: number;
}

export interface CashFlowYear {
  year: number;
  productionKWh: number;
  savingsUSD: number;
  taxCreditUSD: number;
  netCashFlowUSD: number;
  cumulativeCashFlowUSD: number;
}

export interface FinancialSummaryResult {
  systemCapacityKWp: number;
  annualConsumptionKWh: number;
  annualProductionKWh: number;
  energyCoveragePct: number;
  listGrossInvestmentUSD: number; // Inversión Bruta de Lista antes de descuentos
  totalDiscountUSD: number;       // Total descuentos aplicados (USD)
  equipmentDiscountUSD: number;   // Descuento imputado a equipos (afecta base Ley 57-07)
  grossInvestmentUSD: number;      // Inversión Bruta Final tras descuentos
  contractPriceUSD: number;      // Monto acordado y pagable en contrato Año 0 (con ITBIS exonerado si aplica)
  initialOutflowUSD: number;     // Desembolso inicial real para flujo de caja Año 0 (= contractPriceUSD)
  salePricePerWattUSD: number;   // Real live effective turnkey sale price per Wp (e.g. 1.24)
  salePricePerKWpUSD: number;    // Real live effective turnkey sale price per kWp (e.g. 1241.69)
  solarInvestmentUSD: number;
  batteryInvestmentUSD: number;
  equipmentPortionUSD: number;   // Base de Equipos para Ley 57-07 (sin mano de obra)
  laborPortionUSD: number;       // Porción de Mano de Obra y Materiales
  itbisSavedUSD: number;
  ley5707CreditUSD: number;
  netInvestmentUSD: number;
  year1SavingsUSD: number;
  /** Solo con facturación por bloques: crédito que sobra al cierre del año y su liquidación (incluida en `year1SavingsUSD`). */
  annualCreditSettlementKWh?: number;
  annualCreditSettlementUSD?: number;
  total25YearSavingsUSD: number;
  paybackYears: number;
  /** false si la inversión no se recupera dentro de la vida útil (o no hay comparación de ahorro): `paybackYears` no aplica. */
  paybackReached: boolean;
  irrPct: number;
  /** false si los flujos no tienen TIR en [-99 %, 1000 %] (o no hay comparación de ahorro): `irrPct` vale 0 y no aplica. */
  irrDefined: boolean;
  npvUSD: number;
  roi25YrPct: number;
  co2AvoidedTonsPerYear: number;
  /** Solo sistemas aislados (`off_grid`): energía anual no servida (kWh). */
  annualUnservedKWh?: number;
  monthlyBreakdown: MonthlyEnergyResult[];
  cashFlow25Years: CashFlowYear[];
  costMatrix: CostMatrixSummary;
  batteryUsableKWh: number;
  batteryBackupAutonomyHours: number;
  customItemsTotalUSD: number;
  customItemsITBISUSD: number;
  customItemsNonExoneratedITBISUSD: number;
  commercialPreTaxSubtotalUSD: number;
  customItemsList: CustomQuotationItem[];
  customDiscountsList: CustomQuotationDiscount[];
}

export interface DocumentCustomization {
  // Company / Issuer Info
  companyName?: string;            // Default: 'electsun'
  companySlogan?: string;          // Default: 'El sol a tu favor'
  companyFooterText?: string;      // Default: 'Calle Ercilia Pepín #1, Plaza Toledo | Local 307 | Arroyo Manzano | Santo Domingo, RD | electsun.net'
  companyPhone?: string;          // e.g. '+1 (809) 378-6590'
  companyEmail?: string;          // e.g. 'info@electsun.com.do'
  companyRnc?: string;            // e.g. '1-31-12345-6'
  
  // Client & Proposal Presentation
  contactName?: string;           // Default: project.client.name
  clientPhone?: string;           // Default: project.client.contactPhone
  clientEmail?: string;           // Default: project.client.contactEmail
  quoteDate?: string;             // Fecha personalizada de emisión/cotización para todo el PDF
  validityNote?: string;          // Default: 'Precios sujetos a disponibilidad de inventario. Cotización válida por 7 días laborables.'
  
  // Warranties & Guarantees
  panelWarrantyText?: string;     // Default: '25 Años de Producción Lineal'
  inverterWarrantyText?: string;  // Default: '5 a 10 Años de Fábrica'
  batteryWarrantyText?: string;   // Default: '5 a 10 Años (según fabricante)'
  workmanshipWarrantyText?: string; // Default: '1 Año en Instalación y Soporte'
  
  // Management & Turnkey Services ("Nos encargamos de gestionar")
  servicesIncludedText?: string;  // Default: 'Permisos y Tramitación ante CNE y Distribuidora, Medición Neta, Planos Eléctricos, Instalación Certificada y Puesta en Marcha.'
  
  // Watermark Settings
  watermarkOpacity?: number;      // Default: 0.15 (15% opacity)
  
  // Custom Images (Base64 data URLs)
  coverLogoBase64?: string;       // Custom cover page logo (overrides default)
  webHeaderLogoBase64?: string; // Independent color logo for the web header
  headerLogoBase64?: string;      // Custom header logo (overrides default)
  watermarkLogoBase64?: string;   // Custom watermark image (overrides default)

  // Institutional Presentation & About Us
  companyWebsite?: string;        // Default: 'electsun.net'
  companyInstagram?: string;      // Default: 'Electsunrd'
  aboutUsIntroText?: string;      // Default: 'En ELECTSUN, transformamos la energía solar en una solución inteligente...'
  aboutUsTransitionText?: string; // Default: 'Descubre cómo nuestros productos y servicios pueden ayudarte a aprovechar al máximo la energía del sol.'
  whyChooseUsText?: string;       // Default: 'En ELECTSUN, nuestra misión es brindarte soluciones solares...'
  regulatoryNote?: string;        // Default: Resolucion SIE-007-2026-REG & BTS1/BTS2 net metering notes

  // Solar Benefits & Technical Intro (Pages 4 & 5)
  ley5707ObjectivesIntroText?: string;       // Default: 'La **Ley 57-07 sobre Incentivo al Desarrollo...'
  techIntroWhatIsText?: string;              // Default: 'Un sistema fotovoltaico es el conjunto integrado...'
  techIntroHowItWorksParagraph1?: string;    // Default: 'La cantidad de energía eléctrica producida...'
  techIntroHowItWorksParagraph2?: string;    // Default: 'Las celdas fotovoltaicas absorben la radiación...'

  // Project Description & Technical Proposal (Page 6)
  projectSummarySubtitle?: string;           // Default: 'Criterios de dimensionamiento técnico para {client}'
  projectEngineeringScopeText?: string;      // Default: 'junto con todos los componentes de ingeniería complementarios...'
  customProjectSummaryParagraph1?: string;   // Optional full override for paragraph 1
  customProjectSummaryParagraph2?: string;   // Optional full override for paragraph 2

  // Custom Extra Table of Contents Items (Appended Annexes / Extra Pages)
  extraTocItems?: ExtraTOCItem[];

  // 📎 Documentos y Fichas Técnicas PDF Adjuntas para Fusión Automática
  attachedPdfs?: AttachedPDFDocument[];

  // 📑 Orden personalizado de secciones / páginas de la propuesta (IDs de sección)
  sectionOrder?: string[];

  // ⚡ Visualización de autoconsumo en la propuesta PDF (true por defecto)
  showSelfConsumptionInProposal?: boolean;

  // Textos del editor del documento sin campo heredado (clave estable de shared/documentTexts).
  texts?: Record<string, string>;
  // Diseño persistente del documento: visibilidad de secciones, tema y cabecera/pie.
  layout?: DocumentLayoutSettings;
  // Fichas automáticas del catálogo que el usuario retiró (sourceDatasheetKey).
  dismissedDatasheetKeys?: string[];
}

export interface DocumentLayoutSettings {
  hiddenSections?: string[];
  visibleSections?: string[];
  themeId?: string;
  showHeadersFooters?: boolean;
}

export interface AttachedPDFDocument {
  sourceDatasheetKey?: string; // Deduplicate catalog assets across equipment variants.
  id: string;                    // ID único (ej. 'att-1725370000000-xyz')
  fileName: string;              // Nombre original del archivo (ej. 'Canadian_Solar_600W.pdf')
  fileSize: number;              // Tamaño en bytes
  pageCount: number;             // Cantidad exacta de páginas del documento PDF
  title: string;                 // Título descriptivo (ej. 'Ficha Técnica Canadian Solar TOPBiHiKu6')
  subtitle?: string;             // Subtema o descripción opcional
  uploadedAt: string;            // Fecha de subida ISO
  enabled: boolean;              // Si se fusionará al exportar la propuesta final
  addToTableOfContents: boolean; // Si se reflejará correlativamente en el Índice de la propuesta
  thumbnailDataUrl?: string;     // Preview visual real (Data URL JPEG) de la primera página
  origin?: 'manual' | 'catalog'; // 'catalog' = ficha anexada automáticamente desde el equipo
  catalogItemId?: string;
  assetId?: string;              // Activo del servidor (equipment_assets) para recuperar los bytes
  pageCountPending?: boolean;
}

export interface ExtraTOCItem {
  id: string;
  title: string;
  subtitle?: string;
  pageCount?: number; // Number of pages this extra section occupies (default: 1)
}

export type UserRole = 'ADMIN' | 'EDITOR' | 'LECTOR' | 'CATALOGO' | 'VIEWER';

export interface UserProfile {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  organizationId: string;
  organizationName?: string;
  isActive?: boolean;
  authVersion?: number;
  /** Contraseña temporal pendiente de cambiar (`SessionUser`): la puerta pide una propia antes de seguir. */
  mustChangePassword?: boolean;
  /**
   * Niveles por módulo que manda la API con la sesión (ADR 0016). Sin ellos (API anterior), los del rol: `can(user, …)`.
   * Al cambiar, la caché del espacio se ajusta (`applyModulePermissions`).
   */
  permissions?: import('../../shared/permissions').ModulePermissions;
}

export interface SyncSettings {
  serverUrl: string; // e.g. 'https://solarsim.electsun.net'
  autoSyncEnabled: boolean;
  lastSyncTimestamp: string | null;
  authToken: string | null;
  currentUser: UserProfile | null;
}

export interface ProjectSimulation {
  proposalLink?: import("../../shared/proposalLinks").ProposalLink;
  commercial?: import('../../shared/proposalCommercial').ProposalCommercial;
  /**
   * Consumo con que nació la propuesta cuando no había datos (F2b, ADR 0009): la fábrica pone 12 × `monthlyKWh` y lo marca.
   * La propuesta se considera con consumo ESTIMADO mientras sus doce meses sigan siendo ese valor (`isConsumptionEstimated`), o
   * `adjustedKWh`: el que dejó un cambio relativo («súbele 200») sobre la estimación, que sigue sin ser un dato del cliente. Un consumo
   * indicado después lo borra (`settleConsumptionEstimate`) y deshacer lo recupera: la marca es una sección más del diario;
   * sin el campo, el comportamiento de siempre.
   */
  consumptionEstimate?: { kind: 'factory_default'; monthlyKWh: number; adjustedKWh?: number };
  aiSource?: { consumptionSource?: ExtractedInvoiceData["consumptionSource"]; energyRateSource?: ExtractedInvoiceData["energyRateSource"]; extractedFromFileName?: string; modelUsed?: string; requestedModel?: string; notes?: string };
  organizationId?: string;
  syncServerUrl?: string;
  id: string;
  createdAt: string;
  updatedAt: string;
  status: 'Draft' | 'Final' | 'Archived';
  client: ClientInfo;
  specs: SystemSpecs;
  rates: UtilityRates;
  financials: FinancialParams;
  monthlyConsumption: number[]; // 12 months in kWh
  customization?: DocumentCustomization;
  // Cliente del directorio (independiente del nombre impreso en client.name).
  clientId?: string;
  // Enterprise Sync & Authorship Metadata
  authorId?: string;
  authorName?: string;
  authorEmail?: string;
  lastModifiedBy?: string;
  lastModifiedAt?: string;
  version?: number;
  syncStatus?: 'synced' | 'pending' | 'local_only' | 'conflict';
  isDeleted?: boolean;
  deletedAt?: string | null; // ISO 8601 timestamp cuando se envió a papelera
  deletedBy?: string | null; // Nombre o identificador del usuario que lo eliminó
  folderId?: string; // Optional custom folder assignment
  pendingCanonicalAck?: { version: number }; // Durable sparse ACK; never re-send before authoritative readback
  baseVersion?: number; // Base version when editing started for optimistic concurrency
  companyProfileId?: string; // Associated Company Profile ID
  /**
   * Bloqueo de un ADMIN (ADR 0016). Lo sirve la API desde sus columnas solo si está bloqueada y descarta el que envíe un
   * cliente; una copia (duplicar, bifurcar, importar) nunca lo hereda (`withoutLock`).
   */
  lock?: import('../../shared/projectLock').ProposalLock;
}

export * from './folder';
export * from './companyProfile';
export * from './versionHistory';
export * from './notification';

export type UpdateState = 'idle' | 'checking' | 'available' | 'not-available' | 'downloading' | 'downloaded' | 'installing' | 'error';

export interface PlatformInfo {
  platform: 'win32' | 'linux' | 'darwin' | string;
  isAppImage: boolean;
  /** Windows portátil: se actualiza descargando la release, nunca con el instalador NSIS. */
  isPortable?: boolean;
  isArchLinux: boolean;
  isDebian: boolean;
}

export interface UpdateInfo {
  state: UpdateState;
  version?: string;
  releaseDate?: string;
  releaseNotes?: string | null;
  progressPct?: number;
  transferredBytes?: number;
  totalBytes?: number;
  error?: string;
}

export * from './aiInvoice';
export * from './equipment';

declare global {
  interface Window {
    electronAPI?: {
      printToPDF: () => Promise<{ success: boolean; filePath?: string; cancelled?: boolean; error?: string }>;
      checkForUpdates: () => Promise<{ success: boolean; message?: string; error?: string; updateInfo?: UpdateInfo }>;
      downloadUpdate: () => Promise<{ success: boolean; error?: string }>;
      /** `success: false`: no había instalador que lanzar y la app sigue abierta. */
      quitAndInstall: () => Promise<{ success: boolean; error?: string }>;
      onUpdateStatus: (callback: (info: UpdateInfo) => void) => () => void;
      getAppVersion: () => Promise<string>;
      /** PDF e imágenes copiados en el gestor de archivos; los lee el proceso principal (electron/clipboard). */
      readClipboardFiles?: () => Promise<{ name: string; bytes: Uint8Array }[]>;
      getPlatformInfo: () => Promise<PlatformInfo>;
      /** Abre http(s) o mailto: permitido (shared/externalUrl.ts); `false` si el proceso principal lo rechaza. */
      openExternalUrl: (url: string) => Promise<boolean>;
      installLinuxPackage: (packageType: 'pacman' | 'deb', version: string) => Promise<{ success: boolean; error?: string }>;
      mcp?: import('../../shared/agentTools/bridge').ElectronMcpApi;
    };
  }
}
