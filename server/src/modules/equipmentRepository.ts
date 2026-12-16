import type { Row } from "../sql.js";

/** Columns of `equipment_catalog` that hold a number, by the field of the API. */
export const NUMERIC_COLUMNS = {
  powerW: "power_w",
  powerKW: "power_kw",
  capacityKWh: "capacity_kwh",
  voltageV: "voltage_v",
  dodPct: "dod_pct",
  efficiencyPct: "efficiency_pct",
  tempCoeff: "temp_coeff",
} as const;

/** Suppliers and attached files belong to the organization that uploaded them, even on shared reference models. */
const PRIVATE_DETAILS = [
  ...["supplierPrices", "preferredSupplierId", "datasheetAssetId", "datasheetName", "imageAssetIds", "imageNames"],
];

export function equipmentItem(row: Row, organizationId: string) {
  const own = row.organization_id === organizationId;
  const details = { ...(row.details ?? {}) };
  if (!own) for (const key of PRIVATE_DETAILS) delete details[key];
  const numbers = Object.entries(NUMERIC_COLUMNS).map(([field, column]) => [
    field,
    row[column] == null ? undefined : Number(row[column]),
  ]);
  return {
    ...details,
    id: row.id,
    organizationId: row.organization_id,
    version: row.version,
    baseVersion: row.version,
    type: row.type,
    brand: row.brand,
    modelSeries: row.model_series,
    displayName: row.display_name,
    ...Object.fromEntries(numbers),
    category: row.category,
    voltageMPPT: row.voltage_mppt,
    supplierPrices: own && Array.isArray(row.supplier_prices) ? row.supplier_prices : [],
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

/** Fields stored in `details`; anything else a client sends is dropped. */
export const EQUIPMENT_DETAIL_KEYS = [
  ...["voc", "isc", "vmp", "imp", "annualDegradation", "cellType", "bifacialityPct", "maxAcPowerKW", "maxPvPowerKW"],
  ...["maxPvPowerSource", "maxEfficiencyPct", "mpptCount", "capacityAh", "batteryEfficiencyPct", "cycles"],
  ...["chemistry", "maxChargeCurrentA", "maxDischargeCurrentA", "dimensions", "weightKg", "isCustom"],
  ...["preferredSupplierId", "datasheetAssetId", "datasheetName", "imageAssetIds", "imageNames", "datasheetUrl"],
  ...["mpptEfficiencyPct", "batteryVoltageRange", "chargeVoltageV"],
];
