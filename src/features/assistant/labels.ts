import { GRID_CONNECTION_LABELS, isGridConnectionMode } from '../../../shared/gridConnection';
import { SUPPLY_ALTERNATIVE_LABELS, isSupplyAlternative } from '../../../shared/offGridSupply';
const labels: Record<string, string> = {
  name: 'Nombre del cliente', company: 'Empresa del cliente', province: 'Provincia', location: 'Ubicación', address: 'Dirección',
  distributor: 'Distribuidora', tariffCode: 'Código tarifario', quoteValidityDays: 'Vigencia (días)', quoteDate: 'Fecha de cotización',
  contactPerson: 'Contacto', contactPhone: 'Teléfono', contactEmail: 'Correo', nic: 'NIC', nis: 'NIS', rnc: 'RNC', contractNumber: 'Contrato',
  circuit: 'Circuito', meterNumber: 'Medidor', voltagePhase: 'Fases y tensión', monthlyConsumption: 'Consumos mensuales (kWh)',
  panels: 'Grupos de paneles', inverters: 'Grupos de inversores', batteries: 'Grupos de baterías', panelPowerW: 'Potencia del panel (W)',
  panelCount: 'Cantidad de paneles', inverterPowerKW: 'Potencia del inversor (kW)', inverterCount: 'Cantidad de inversores',
  hasBattery: 'Almacenamiento con baterías', batteryCapacityKWh: 'Capacidad de batería (kWh)', batteryCount: 'Cantidad de baterías',
  systemLosses: 'Pérdidas del sistema (%)', annualDegradation: 'Degradación anual (%)', panelEfficiency: 'Eficiencia del panel (%)',
  tempCoeff: 'Coeficiente de temperatura', autoCalculatePanels: 'Dimensionamiento automático', autoSupplierPricing: 'Precio automático del proveedor',
  pricingMode: 'Modalidad de precio', saleMarginMultiplier: 'Factor de venta', dopExchangeRate: 'Cambio DOP por USD',
  pricePerWattUSD: 'Precio por W (USD)', pricePerKWpUSD: 'Precio por kWp (USD)', panelUnitPriceUSD: 'Costo del panel (USD)',
  inverterUnitPriceUSD: 'Costo del inversor (USD)', batteryUnitPriceUSD: 'Costo de batería (USD)', batteryCostUSD: 'Costo de baterías (USD)',
  installationUnitPriceUSD: 'Mano de obra (USD/kWp)', installationServicesDesc: 'Servicios de instalación',
  directPriceSurplusTarget: 'Destino del excedente de precio', energyCostPerKWh: 'Tarifa de energía (USD/kWh)',
  targetCoveragePct: 'Cobertura objetivo (%)', currency: 'Moneda', usdExchangeRate: 'Cambio DOP por USD',
  gridExportFeePct: 'Retención de excedentes (%)', isZeroExport: 'Inyección cero', gridConnection: 'Conexión a la red',
  supplyAlternative: 'Alternativa de suministro (aislado)', generatorCostPerKWh: 'Costo del generador (USD/kWh)',
  netMeteringRegime: 'Régimen de medición neta', gridUseChargeDOPPerKWh: 'Cargo por uso de la red (RD$/kWh inyectado)',
  annualEnergyInflationPct: 'Inflación de energía anual (%)', applyLey5707: 'Crédito fiscal Ley 57-07', applyITBISExemption: 'Exoneración de ITBIS',
  discountRatePct: 'Tasa de descuento (%)', projectLifespanYears: 'Vida del proyecto (años)', co2FactorKgPerKWh: 'Factor CO₂ (kg/kWh)',
  customItems: 'Ítems adicionales', customDiscounts: 'Descuentos', brand: 'Marca', modelSeries: 'Modelo', displayName: 'Nombre del equipo',
  powerW: 'Potencia nominal (W)', powerKW: 'Potencia nominal (kW)', capacityKWh: 'Capacidad nominal (kWh)', capacityAh: 'Capacidad nominal (Ah)',
  voltageV: 'Tensión nominal (V)', efficiencyPct: 'Eficiencia (%)', maxAcPowerKW: 'Potencia máxima AC (kW)', maxPvPowerKW: 'Potencia máxima FV (kW)',
  maxEfficiencyPct: 'Eficiencia máxima (%)', mpptCount: 'Cantidad de MPPT', voltageMPPT: 'Rango MPPT',
  batteryVoltageRange: 'Rango de tensión de batería', dodPct: 'Profundidad de descarga (%)', batteryEfficiencyPct: 'Eficiencia de batería (%)',
  cycles: 'Ciclos', chemistry: 'Química', dimensions: 'Dimensiones', weightKg: 'Peso (kg)', category: 'Categoría',
};
export function assistantFieldLabel(field: string) { return labels[field] || field.replace(/([a-z])([A-Z])/g, '$1 $2'); }
export function assistantValueLabel(value: unknown) {
  if (typeof value === 'boolean') return value ? 'Sí' : 'No';
  if (value === 'cost_matrix') return 'Matriz de costos';
  if (value === 'direct_watt') return 'Precio directo';
  if (isGridConnectionMode(value)) return GRID_CONNECTION_LABELS[value];
  if (isSupplyAlternative(value)) return SUPPLY_ALTERNATIVE_LABELS[value];
  if (value === null || value === undefined) return 'Sin dato';
  return typeof value === 'string' ? value : JSON.stringify(value);
}
