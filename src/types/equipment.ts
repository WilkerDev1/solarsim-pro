export type EquipmentType = 'panel' | 'inverter' | 'battery';

export interface SolarEquipmentItem {
  organizationId?: string;
  syncServerUrl?: string;
  version?: number;
  baseVersion?: number;
  id: string;
  type: EquipmentType;
  brand: string;
  modelSeries: string;
  displayName: string;           // Ejem: "Módulos JAM72S30-550/MR (550W)", "Inversor SOLIS S6-GR1P5K 5K (5.0Kw)" o "Batería HinaESS PowerGem Max (16.08kWh)"
  
  // Parámetros de Paneles
  powerW?: number;               // Para paneles en Watts (ej: 550)
  efficiencyPct?: number;        // Eficiencia del módulo % (ej: 22.8)
  tempCoeff?: number;            // Coeficiente de temperatura Pmax %/°C (ej: -0.29)
  annualDegradation?: number;    // % degradación anual posterior al año 1 (ej: 0.4)
  cellType?: string;             // 'TOPCon N-Type', 'PERC', 'Heterounión HJT', etc.
  bifacialityPct?: number;       // Bifacialidad % (ej: 80)
  voc?: number;                  // Voltaje de circuito abierto (V)
  isc?: number;                  // Corriente de cortocircuito (A)
  vmp?: number;                  // Voltaje de máxima potencia (V)
  imp?: number;                  // Corriente de máxima potencia (A)

  // Parámetros de Inversores
  powerKW?: number;              // Para inversores en Kilowatts (ej: 8.0)
  maxAcPowerKW?: number;         // Potencia máxima de salida AC (kW)
  maxPvPowerKW?: number;         // Potencia máxima del arreglo fotovoltaico DC (kW)
  maxPvPowerSource?: 'estimated'; // Procedencia de maxPvPowerKW: ausente = publicado en la ficha o capturado a mano
  maxEfficiencyPct?: number;     // Eficiencia máxima % (ej: 97.5)
  mpptEfficiencyPct?: number;    // Eficiencia MPPT % (ej: 99.9)
  voltageMPPT?: string;          // Rango de voltaje MPPT (ej: "120-500V")
  mpptCount?: number;            // Cantidad de seguidores MPPT (ej: 2)
  batteryVoltageRange?: string;  // Compatibilidad de batería (ej: "40-60V (48V)")

  // Parámetros de Baterías / Almacenamiento
  capacityKWh?: number;          // Capacidad nominal total en kWh (ej: 16.08)
  capacityAh?: number;           // Capacidad en Amperios-hora (ej: 314)
  voltageV?: number;             // Voltaje nominal de batería en V (ej: 51.2)
  chargeVoltageV?: number;       // Voltaje de carga V (ej: 56.5)
  dodPct?: number;               // Profundidad de descarga / DoD % (ej: 90)
  batteryEfficiencyPct?: number; // Eficiencia de carga/descarga % (ej: 95)
  cycles?: number;               // Ciclos de vida útil garantizados (ej: 8000)
  chemistry?: string;            // 'LFP (LiFePO4)', 'NMC', etc.
  maxChargeCurrentA?: number;    // Corriente máxima de carga continua (A) (ej: 165)
  maxDischargeCurrentA?: number; // Corriente máxima de descarga continua (A) (ej: 165)

  // Parámetros Generales
  category?: string;             // 'Bifacial TOPCon', 'Híbrido Split Phase', 'Batería LFP', etc.
  dimensions?: string;           // ej: "2382 x 1134 x 30 mm" o "900 x 445 x 230 mm"
  weightKg?: number;             // ej: 33.6 o 120
  datasheetUrl?: string;
  datasheetAssetId?: string;
  datasheetName?: string;
  imageAssetIds?: string[];
  imageNames?: string[];
  isCustom?: boolean;            // Creado por el usuario / escaneado con IA
  createdAt: string;
  updatedAt: string;

  // 💰 Soporte Multi-Proveedor & Cotizaciones
  supplierPrices?: EquipmentSupplierPrice[];
  preferredSupplierId?: string; // ID del proveedor predeterminado
}

export interface EquipmentSupplierPrice {
  id: string;                    // ej: "sp-enersys-1725368000"
  supplierName: string;          // ej: "Enersys RD", "RAAS Solar", "Fersan Solar"
  priceUSD: number;              // Precio unitario de compra en USD
  currency?: 'USD' | 'DOP';      // Moneda del catálogo (internamente se estandariza en USD)
  priceDOP?: number;             // Precio en DOP si fue cotizado en pesos
  sku?: string;                  // Código o SKU del proveedor
  stockStatus?: 'in_stock' | 'on_order' | 'out_of_stock' | 'consult';
  notes?: string;                // ej: "Precio por pallet", "Incluye entrega en Sto Dgo"
  updatedAt: string;             // Fecha ISO de última actualización
  source?: 'manual' | 'ai_scan'; // Origen del registro
}

export interface ExtractedPriceCatalogItem {
  id: string;
  extractedModelName: string;
  brand: string;
  equipmentType: EquipmentType;
  priceUSD: number;
  originalCurrency?: 'USD' | 'DOP';
  originalPrice?: number;
  sku?: string;
  notes?: string;
  
  // Coincidencia con el catálogo actual
  matchedEquipmentId?: string;   // ID del equipo coincidente
  matchedDisplayName?: string;   // Nombre formateado en catálogo
  matchConfidence: number;       // 0 a 1.0 (ej: 0.95 = 95% coincidencia)
  action: 'update_price' | 'create_new' | 'ignore';
  selected?: boolean;            // Checkbox para aplicar en lote
  /** Evidencia de la fila: página del documento (desde 1) y cita corta. Opcionales. */
  sourcePage?: number;
  sourceText?: string;
  /** Todas las páginas donde aparece el equipo cuando se consolidaron repeticiones (`consolidateUnpricedDuplicates`), en orden. */
  sourcePages?: number[];
  /** El documento no trae precio para esta fila (solo con `keepUnpricedRows`): `priceUSD` es 0 y la fila no se puede importar. */
  priceMissing?: boolean;
}

export interface ExtractedPriceCatalogResult {
  detectedSupplierName: string;
  matchedExistingSupplier?: string | null; // Nombre del proveedor existente en el sistema con el que coincide
  supplierMatchConfidence?: number;        // 0 a 1.0 (ej: 0.95 = 95% coincidencia de proveedor)
  documentDate?: string;
  documentTitle?: string;
  currencyDetected?: 'USD' | 'DOP';
  items: ExtractedPriceCatalogItem[];
}

export interface ExtractedDatasheetData {
  equipmentType: EquipmentType;
  brand: string;
  modelSeries: string;
  documentTitle?: string;
  category?: string;
  specsSummary?: string;
  /** Campos leídos de la ficha que no se pudieron usar (valores inválidos descartados, signos corregidos). */
  warnings?: string[];
  variants: ExtractedEquipmentVariant[];
}

export interface ExtractedEquipmentVariant {
  id: string;
  modelCode: string;             // ej: "CS6.1-72TB-600", "LXP-LB-US 8k" o "PowerGem Max"
  displayName: string;           // ej: "Módulos Canadian Solar TOPBiHiKu6 (600W)" o "Batería HinaESS PowerGem Max (16.08kWh)"
  
  // Paneles
  powerW?: number;
  efficiencyPct?: number;
  tempCoeff?: number;
  annualDegradation?: number;
  voc?: number;
  isc?: number;
  vmp?: number;
  imp?: number;

  // Inversores
  powerKW?: number;
  maxAcPowerKW?: number;
  maxPvPowerKW?: number;
  maxEfficiencyPct?: number;
  voltageMPPT?: string;
  mpptCount?: number;
  batteryVoltageRange?: string;
  // Datos de entrada DC para estimar la FV máxima cuando la ficha no la publica (no se guardan en el catálogo)
  mpptMaxCurrentA?: number;
  dcRatedVoltageV?: number;
  maxPvPowerEstimateKW?: number;
  /** La ficha publicó la FV máxima (kW o %): nunca se ofrece estimación. */
  maxPvPowerPublished?: boolean;
  maxPvPowerSource?: 'estimated';

  // Baterías
  capacityKWh?: number;
  capacityAh?: number;
  voltageV?: number;
  dodPct?: number;
  batteryEfficiencyPct?: number;
  cycles?: number;
  chemistry?: string;
  maxChargeCurrentA?: number;

  // Dimensiones & Peso
  dimensions?: string;
  weightKg?: number;

  selected?: boolean;            // Checkbox en el modal de importación
  /** Evidencia de la variante: página del documento (desde 1) y cita corta. Opcionales. */
  sourcePage?: number;
  sourceText?: string;

  // 🔍 Detección Inteligente de Coincidencias en Catálogo
  matchedEquipmentId?: string;
  matchedDisplayName?: string;
  matchScore?: number;           // 0 a 1.0 (ej: 0.95 = 95% coincidencia)
  matchReason?: string;          // Explicación técnica de la coincidencia
  action?: 'update' | 'create_new'; // 'update': actualizar existente, 'create_new': nuevo ítem independiente
}
