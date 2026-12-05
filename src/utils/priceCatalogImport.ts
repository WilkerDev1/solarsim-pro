import { isWriterRole } from '../../shared/permissions';
import { genericPriceDecision } from '../../shared/equipmentPrices';
import type {
  EquipmentSupplierPrice,
  ExtractedPriceCatalogItem,
  SolarEquipmentItem,
} from "../types/equipment";

const normalizedName = (value: string) =>
  value.normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase("es");
export interface PriceImportScope {
  user?: { role: string; organizationId: string } | null;
  serverUrl?: string;
}

/** Complete batch preflight, before any catalog write. */
export function planPriceCatalogImport(
  selected: ExtractedPriceCatalogItem[],
  catalog: SolarEquipmentItem[],
  supplierName: string,
  scope: PriceImportScope = {},
) {
  if (!selected.length)
    throw new Error("Selecciona al menos una fila con precio.");
  if (!supplierName.trim())
    throw new Error("Completa el nombre del proveedor.");
  const { user } = scope;
  if (user && !isWriterRole(user.role))
    throw new Error("Tu cuenta solo puede consultar el catálogo.");
  const updates: {
    equipmentId: string;
    supplierPrice: EquipmentSupplierPrice;
  }[] = [];
  const creates: SolarEquipmentItem[] = [];
  /** Fila revisada → equipo que recibe su precio (existente o recién creado). */
  const targets: { rowId: string; equipmentId: string; priceUSD: number }[] = [];
  const names = new Set<string>();
  const targetIds = new Set<string>();
  const server = scope.serverUrl?.trim().replace(/\/+$/, "");
  const now = new Date().toISOString();
  for (const item of selected) {
    if (!item.extractedModelName?.trim())
      throw new Error("Una fila seleccionada carece de nombre de modelo.");
    if (!Number.isFinite(item.priceUSD) || item.priceUSD <= 0)
      throw new Error("Revisa los precios de las filas seleccionadas.");
    if (!["panel", "inverter", "battery"].includes(item.equipmentType))
      throw new Error("Una fila seleccionada tiene un tipo desconocido.");
    const name = normalizedName(item.extractedModelName);
    const target =
      item.action === "update_price"
        ? catalog.find(
            (entry) =>
              entry.id === item.matchedEquipmentId &&
              entry.type === item.equipmentType,
          )
        : undefined;
    if (item.action === "update_price") {
      if (!target)
        throw new Error(
          "Un equipo coincidente ya no está disponible. Vuelve a analizar la lista.",
        );
      if (targetIds.has(target.id))
        throw new Error(
          "Varias filas cotizan el mismo modelo. Elige un precio por equipo para este proveedor.",
        );
      if (
        user &&
        ((target.organizationId &&
          target.organizationId !== user.organizationId) ||
          (target.syncServerUrl &&
            target.syncServerUrl.trim().replace(/\/+$/, "") !== server))
      )
        throw new Error(
          "Una coincidencia pertenece a otro ámbito. No se puede actualizar desde esta organización.",
        );
      targetIds.add(target.id);
    } else if (item.action === "create_new") {
      if (names.has(name))
        throw new Error(
          "Varias filas nuevas tienen el mismo nombre. Diferéncialas o selecciona una sola antes de importar.",
        );
      if (catalog.some((entry) => normalizedName(entry.displayName) === name))
        throw new Error(
          "Un nombre ya existe. Vincula esa fila con su modelo del catálogo.",
        );
      names.add(name);
    } else throw new Error("Una fila seleccionada no tiene una acción válida.");
    const priorOffer = target?.supplierPrices?.find(
      (entry) =>
        normalizedName(entry.supplierName) === normalizedName(supplierName),
    );
    const offer: EquipmentSupplierPrice = {
      ...priorOffer,
      id: priorOffer?.id || `sp-${crypto.randomUUID()}`,
      supplierName: supplierName.trim(),
      priceUSD: item.priceUSD,
      currency: item.originalCurrency || "USD",
      priceDOP:
        item.originalCurrency === "DOP" ? item.originalPrice : undefined,
      sku: item.sku || priorOffer?.sku,
      notes: item.notes || priorOffer?.notes,
      stockStatus: "consult",
      updatedAt: now,
      source: "ai_scan",
    };
    const equipmentId = target?.id ?? `eq-${crypto.randomUUID()}`;
    targets.push({ rowId: item.id, equipmentId, priceUSD: item.priceUSD });
    if (target) updates.push({ equipmentId: target.id, supplierPrice: offer });
    else
      creates.push({
        id: equipmentId,
        type: item.equipmentType,
        brand: item.brand || "Fabricante",
        modelSeries: item.extractedModelName.trim(),
        displayName: item.extractedModelName.trim(),
        isCustom: true,
        supplierPrices: [offer],
        createdAt: now,
        updatedAt: now,
      });
  }
  return { updates, creates, targets };
}

/**
 * Columna «Actualizar genérico» de la revisión (ADR 0006 §4): marcada si el equipo no tiene precio genérico, sin
 * marcar si tiene otro distinto, oculta si es igual o el precio no es > 0.
 */
export function genericImportChoice(currentGeneric: number | null | undefined, priceUSD: number): 'hidden' | 'checked' | 'unchecked' {
  const decision = genericPriceDecision(currentGeneric, priceUSD);
  return decision === 'none' ? 'hidden' : decision === 'assign' ? 'checked' : 'unchecked';
}

/** Precios genéricos a fijar tras aplicar el lote: solo las filas marcadas (también las de equipos nuevos). */
export function genericUpdatesFromImport(plan: ReturnType<typeof planPriceCatalogImport>, checkedRowIds: ReadonlySet<string>) {
  return plan.targets.filter((target) => checkedRowIds.has(target.rowId) && target.priceUSD > 0).map(({ equipmentId, priceUSD }) => ({ equipmentId, priceUSD }));
}

/** A rejected store mutation must not be presented as a completed import. */
export function isPriceCatalogPlanApplied(
  plan: ReturnType<typeof planPriceCatalogImport>,
  catalog: SolarEquipmentItem[],
) {
  const hasOffer = (id: string, expected: EquipmentSupplierPrice) =>
    catalog
      .find((entry) => entry.id === id)
      ?.supplierPrices?.some(
        (offer) =>
          offer.id === expected.id &&
          offer.priceUSD === expected.priceUSD &&
          offer.currency === expected.currency &&
          offer.priceDOP === expected.priceDOP &&
          offer.supplierName === expected.supplierName,
      ) === true;
  return (
    plan.updates.every((entry) =>
      hasOffer(entry.equipmentId, entry.supplierPrice),
    ) &&
    plan.creates.every((entry) => hasOffer(entry.id, entry.supplierPrices![0]))
  );
}

/** Clave de identidad de una fila escaneada: tipo + marca (si no está ya en el modelo) + modelo normalizado. */
export function scannedItemKey(item: Pick<ExtractedPriceCatalogItem, 'equipmentType' | 'extractedModelName' | 'brand'>): string {
  const brand = (item.brand ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const model = item.extractedModelName
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/\b(panel(es)?|modulos?|inversor(es)?|baterias?)\b/g, ' ')
    .replace(/[^a-z0-9]/g, '');
  const identity = brand && !model.includes(brand) ? `${brand}${model}` : model;
  return `${item.equipmentType}:${identity}`;
}

/**
 * Consolida las repeticiones SIN precio de una lista escaneada (p. ej. el mismo inversor «CONSULTAR» en la página 1 y en un
 * anexo): queda UNA fila por equipo, con la evidencia de todas sus páginas (`sourcePages`). Una repetición sin precio de un
 * equipo que sí trae precio en otra fila se suma a esa fila como evidencia (nunca le da ni le quita precio). Las filas con
 * precio nunca se fusionan entre sí (dos precios distintos del mismo modelo se revisan por separado, como siempre). Pura y
 * estable: conserva el orden de la primera aparición.
 */
export function consolidateUnpricedDuplicates(items: readonly ExtractedPriceCatalogItem[]): ExtractedPriceCatalogItem[] {
  const pricedByKey = new Map<string, number>();
  items.forEach((item, index) => { if (!item.priceMissing && !pricedByKey.has(scannedItemKey(item))) pricedByKey.set(scannedItemKey(item), index); });
  const out: ExtractedPriceCatalogItem[] = [];
  const outIndex = new Map<number, number>(); // índice de entrada → índice de salida (filas con precio)
  const unpricedByKey = new Map<string, number>(); // clave → índice de salida de la fila sin precio conservada
  const pending: { target: () => number | undefined; page?: number }[] = [];
  items.forEach((item, index) => {
    const key = scannedItemKey(item);
    if (!item.priceMissing) { outIndex.set(index, out.length); out.push({ ...item }); return; }
    const priced = pricedByKey.get(key);
    if (priced !== undefined) { pending.push({ target: () => outIndex.get(priced), page: item.sourcePage }); return; }
    const kept = unpricedByKey.get(key);
    if (kept !== undefined) { pending.push({ target: () => kept, page: item.sourcePage }); return; }
    unpricedByKey.set(key, out.length);
    out.push({ ...item });
  });
  for (const { target, page } of pending) {
    const at = target();
    if (at === undefined || page === undefined) continue;
    const row = out[at];
    const pages = [...new Set([...(row.sourcePages ?? (row.sourcePage !== undefined ? [row.sourcePage] : [])), page])].sort((a, b) => a - b);
    out[at] = { ...row, sourcePage: row.sourcePage ?? pages[0], ...(pages.length > 1 ? { sourcePages: pages } : {}) };
  }
  return out;
}
