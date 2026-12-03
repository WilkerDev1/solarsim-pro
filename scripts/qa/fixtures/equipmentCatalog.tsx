/** Disposable synthetic fixture: all requests are intercepted locally. */
import { createRoot } from "react-dom/client";
import { EquipmentManagerSettingsTab } from "../../../src/components/common/EquipmentManagerSettingsTab";
import { SupplierPricesDetailModal } from "../../../src/components/common/SupplierPricesDetailModal";
import { AIDatasheetScannerModal } from "../../../src/components/common/AIDatasheetScannerModal";
import { useSimulationStore } from "../../../src/store/useSimulationStore";
import { ConfirmDialog } from "../../../src/components/common/ConfirmDialog";
import "../../../src/index.css";
import { matchesPriceHistoryFilter, parsePriceHistoryFilter } from "../../../shared/priceHistoryFilter";
const params = new URLSearchParams(location.search);
const dark = params.get("theme") === "dark";
// Like App.tsx: Tailwind dark variants hang from the root element.
document.documentElement.classList.toggle("dark", dark);
const offline = params.has("offline");
const withAssets = params.has("assets");
/** `?assets=1`: synthetic images and datasheets so the catalog previews render real thumbnails. */
async function syntheticAssets() {
  const { PDFDocument, StandardFonts, rgb } = await import("pdf-lib");
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.HelveticaBold);
  for (const page of [1, 2, 3]) {
    const sheet = pdf.addPage([595, 842]);
    sheet.drawRectangle({ x: 0, y: 742, width: 595, height: 100, color: rgb(0.06, 0.55, 0.38) });
    sheet.drawText(`Ficha QA · página ${page}`, { x: 40, y: 780, size: 28, font, color: rgb(1, 1, 1) });
  }
  const canvas = document.createElement("canvas");
  canvas.width = 320;
  canvas.height = 320;
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#1e3a8a";
  context.fillRect(0, 0, 320, 320);
  context.fillStyle = "#93c5fd";
  for (let row = 0; row < 6; row++) for (let col = 0; col < 4; col++) context.fillRect(20 + col * 72, 20 + row * 48, 64, 40);
  const png = await new Promise<Blob>((resolve) => canvas.toBlob((blob) => resolve(blob!), "image/png"));
  return { pdf: await pdf.save(), png: new Uint8Array(await png.arrayBuffer()) };
}
const assets = withAssets ? await syntheticAssets() : null;
const assetPatch = (index: number) =>
  !withAssets ? {} : index % 3 === 0
    ? { imageAssetIds: ["qa-image"], imageNames: ["Vista frontal"], datasheetAssetId: "qa-datasheet" }
    : index % 3 === 1
      ? { datasheetAssetId: "qa-datasheet", datasheetName: "5f3b762bf4e99b1.pdf" }
      : { datasheetAssetId: undefined, datasheetName: undefined };
const item = {
  id: "qa-panel",
  organizationId: "qa-org",
  syncServerUrl: "https://qa.example.invalid",
  type: "panel" as const,
  displayName: "Módulo QA Solar Serie A (600W)",
  brand: "QA Solar",
  modelSeries: "Serie A-600",
  category: "Bifacial N-Type TOPCon",
  powerW: 600,
  efficiencyPct: 22.2,
  tempCoeff: -0.29,
  annualDegradation: 0.4,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  supplierPrices: [
    {
      id: "offer-qa",
      supplierName: "Proveedor de prueba",
      priceUSD: 90,
      currency: "USD" as const,
      stockStatus: "in_stock" as const,
      sku: "QA-600",
      notes: "Precio unitario de prueba",
      updatedAt: new Date().toISOString(),
    },
  ],
  datasheetAssetId: "qa-datasheet",
  datasheetName: "Familia QA Solar.pdf",
};
/**
 * `?history`: three suppliers (one quoted in pesos) and a year of synthetic price records with a generic price. The
 * fake API applies the filters with the shared semantics, like `GET /api/equipment-prices`.
 */
const withHistory = params.has("history");
const day = (daysAgo: number) => new Date(Date.now() - daysAgo * 86_400_000).toISOString();
const historyOffers = [
  { ...item.supplierPrices[0], id: "offer-qa", supplierName: "Proveedor de prueba", priceUSD: 88 },
  { ...item.supplierPrices[0], id: "offer-caribe", supplierName: "Distribuidora Solar del Caribe", priceUSD: 93, sku: "DSC-600" },
  { ...item.supplierPrices[0], id: "offer-peso", supplierName: "Energía en Pesos SRL", priceUSD: 96.67, currency: "DOP" as const, priceDOP: 5800, sku: "EP-600" },
];
let historySeq = 0;
const historyRecord = (daysAgo: number, extra: Record<string, unknown>) => ({
  id: `po-00000000-0000-4000-8000-${String(++historySeq).padStart(12, "0")}`,
  seq: historySeq,
  equipmentId: "qa-panel",
  kind: "observation",
  source: "supplier_offer",
  observedAt: day(daysAgo),
  createdByName: "Consultora QA",
  voidedAt: null,
  ...extra,
});
const historyRows = [
  ...[[360, 104], [300, 101], [240, 99], [170, 97], [110, 94], [60, 92], [20, 90]].map(([ago, price]) =>
    historyRecord(ago, { priceUSD: price, supplierName: "Proveedor de prueba", supplierOfferId: "offer-qa", originalCurrency: "USD", originalPrice: price })),
  ...[[330, 108], [200, 103], [80, 96], [12, 93]].map(([ago, price]) =>
    historyRecord(ago, { priceUSD: price, supplierName: "Distribuidora Solar del Caribe", supplierOfferId: "offer-caribe", originalCurrency: "USD", originalPrice: price })),
  ...[[280, 6300], [150, 6050], [45, 5800]].map(([ago, dop]) =>
    historyRecord(ago, { priceUSD: Math.round((dop / 60) * 100) / 100, supplierName: "Energía en Pesos SRL", supplierOfferId: "offer-peso", originalCurrency: "DOP", originalPrice: dop })),
  historyRecord(250, { kind: "generic", source: "manual", priceUSD: 100 }),
  historyRecord(95, { kind: "generic", source: "supplier_offer", priceUSD: 95, supplierName: "Distribuidora Solar del Caribe" }),
  historyRecord(70, { priceUSD: 115, source: "proposal", projectId: "qa-project", projectName: "Hotel QA", projectCode: "SP-QA-1", originalCurrency: "USD", originalPrice: 115 }),
  historyRecord(40, { priceUSD: 150, supplierName: "Proveedor de prueba", originalCurrency: "USD", originalPrice: 150, voidedAt: day(39) }),
];
const historyGeneric = historyRows.filter((row) => row.kind === "generic").at(-1)!;
useSimulationStore.setState({
  equipmentChanges: {},
  equipmentCatalog: params.has("suppliers")
    ? Array.from({ length: 9 }, (_, index) => ({
        ...item,
        id: `qa-${index}`,
        displayName:
          [
            "Módulo QA Solar TOPCon 620 W",
            "Inversor híbrido QA 16 kW split phase",
            "Batería QA LiFePO4 16.08 kWh",
          ][index % 3] + (index > 2 ? ` · Serie ${index + 1}` : ""),
        type: (["panel", "inverter", "battery"] as const)[index % 3],
        ...assetPatch(index),
        brand: ["QA Solar", "QA Power", "QA Storage"][index % 3],
        supplierPrices: [
          {
            ...item.supplierPrices[0],
            id: `offer-${index}`,
            supplierName: "Distribuidora Solar del Caribe",
            priceUSD: [95, 2300, 1450][index % 3],
            stockStatus: (
              ["in_stock", "on_order", "out_of_stock", "consult"] as const
            )[index % 4],
          },
          ...(index < 4
            ? [
                {
                  ...item.supplierPrices[0],
                  id: `alternative-${index}`,
                  supplierName:
                    index < 2
                      ? "Energía y Suministros"
                      : "Almacén Fotovoltaico",
                  priceUSD: 120 + index * 200,
                },
              ]
            : []),
        ],
      }))
    : [{...item,supplierPrices:params.has("emptyOffers")?[]:withHistory||params.has("withPeso")?historyOffers:item.supplierPrices,...assetPatch(0)}],
  ...(withHistory ? { genericPrices: { "qa-panel": { priceUSD: historyGeneric.priceUSD as number, observedAt: historyGeneric.observedAt, observationId: historyGeneric.id } } } : {}),
  projects: [],
  sidebarTheme: dark ? "dark" : "light",
  workspaceScope: "https://qa.example.invalid|qa-org",
  geminiApiKey: "synthetic-qa-only",
  syncSettings: {
    serverUrl: "https://qa.example.invalid",
    authToken: "synthetic-qa-only",
    autoSyncEnabled: false,
    lastSyncTimestamp: null,
    currentUser: {
      id: "qa-user",
      name: "Consultora QA",
      email: "qa@example.invalid",
      role: params.has("reader") ? "VIEWER" : "ADMIN",
      organizationId: "qa-org",
    },
  },
});
Object.assign(window, { qaCatalogStore: useSimulationStore });
const extraction = {
  equipmentType: "panel",
  brand: "QA Solar",
  modelSeries: "Serie B",
  documentTitle: "Familia QA",
  category: "TOPCon",
  variants: [610, 620].map((powerW) => ({
    modelCode: `QA-B-${powerW}`,
    displayName: `Módulo QA Solar Serie B (${powerW}W)`,
    powerW,
    efficiencyPct: 22.5,
  })),
};
window.fetch = async (url, init) => {
  if (String(url).includes("generativelanguage.googleapis.com"))
    return new Response(
      JSON.stringify({
        candidates: [
          {
            content: { parts: [{ text: JSON.stringify(extraction) }] },
            finishReason: "STOP",
          },
        ],
      }),
    );
  if (
    String(url).endsWith("/api/equipment-assets") &&
    init?.method === "POST"
  ) {
    if (offline) throw new TypeError("Servidor QA apagado");
    const file = (init.body as FormData).get("file") as File;
    return new Response(
      JSON.stringify({
        success: true,
        asset: {
          id: "qa-shared-asset",
          name: file.name,
          kind: (init.body as FormData).get("kind"),
        },
      }),
    );
  }
  if (assets && String(url).endsWith("/api/equipment-assets/qa-image"))
    return new Response(assets.png, { headers: { "Content-Type": "image/png" } });
  if (assets && String(url).endsWith("/api/equipment-assets/qa-datasheet"))
    return new Response(assets.pdf, { headers: { "Content-Type": "application/pdf" } });
  if (String(url).includes("/api/equipment-assets/"))
    return new Response("%PDF-1.7 synthetic", {
      headers: { "Content-Type": "application/pdf" },
    });
  if (withHistory && String(url).includes("/api/equipment-prices/generic"))
    return Response.json({ success: true, prices: { "qa-panel": { priceUSD: historyGeneric.priceUSD, observedAt: historyGeneric.observedAt, observationId: historyGeneric.id } } });
  if (withHistory && String(url).includes("/api/equipment-prices?")) {
    const query = new URL(String(url)).searchParams;
    const lists: Record<string, string[]> = {};
    for (const key of new Set(query.keys())) lists[key] = query.getAll(key);
    const filter = parsePriceHistoryFilter(lists);
    if (!filter.ok) return Response.json({ success: false, error: filter.error }, { status: 400 });
    const observations = historyRows.filter((row) => matchesPriceHistoryFilter(row as never, filter.value)).sort((a, b) => b.seq - a.seq);
    const suppliers = [...new Set(historyRows.filter((row) => row.supplierName && row.kind === "observation" && row.source !== "proposal" && !row.voidedAt).map((row) => row.supplierName as string))].sort();
    return Response.json({ success: true, observations, nextBefore: null, ...(query.has("before") ? {} : { suppliers }) });
  }
  if (String(url).endsWith("/api/equipment/batch"))
    return new Response(
      JSON.stringify({ success: true, syncedCount: 1, equipment: [] }),
    );
  throw new Error(`Unexpected network in fixture: ${String(url)}`);
};
createRoot(document.getElementById("root")!).render(
  <div
    style={
      params.has("suppliers")
        ? { maxWidth: params.has("narrow") ? 720 : 1100, margin: "0 auto" }
        : undefined
    }
    className={`min-h-screen p-6 ${dark ? "bg-[#141619] text-zinc-100" : "bg-slate-50 text-slate-900"}`}
  >
    <EquipmentManagerSettingsTab isDark={dark} />
    <SupplierPricesDetailModal/><AIDatasheetScannerModal /><ConfirmDialog />
  </div>,
);
/**
 * `?history&open`: opens the offers modal on the history view (for headless screenshots). Optional filters, set through
 * the real controls: `period=6m`, `from=2026-01-01&to=2026-06-30` (custom), `type=supplier|generic`,
 * `currency=USD|DOP`, `supplier=<name>` (repeatable).
 */
/**
 * `?tab=suppliers`: opens the Proveedores view. `?open=offers` (any data set): opens the price modal of the first item
 * and stops there. `?newItem`: opens the new-equipment flow.
 */
const clickText = async (text: string) => {
  for (let i = 0; i < 100; i++) {
    const button = [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === text || (b.getAttribute("role") === "tab" && b.textContent?.trim().startsWith(text)));
    if (button) return button.click();
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
};
if (params.get("tab") === "suppliers") void clickText("Proveedores");
if (params.has("newItem") || params.has("addMenu"))
  void clickText("Agregar equipo").then(async () => {
    if (!params.has("newItem")) return;
    for (let i = 0; i < 100; i++) {
      const manual = document.querySelector<HTMLButtonElement>('[role="menuitem"]');
      if (manual) return manual.click();
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  });
/** `?editItem`: opens the equipment editor on the first item (`&withPeso` adds an offer quoted in RD$). */
if (params.has("editItem")) void clickText(params.has("reader") ? "Consultar" : "Editar");
/** `&expand`: opens the editor's collapsible sections (`&addOffer` also opens a new offer form). */
if (params.has("expand"))
  void (async () => {
    for (let i = 0; i < 100 && !document.querySelector("#equipment-editor-form summary"); i++) await new Promise((resolve) => setTimeout(resolve, 50));
    document.querySelectorAll<HTMLElement>("#equipment-editor-form summary").forEach((summary) => summary.click());
    if (params.has("addOffer")) setTimeout(() => void clickText("Agregar oferta"), 100);
  })();
if (params.get("open") === "offers") useSimulationStore.getState().openSupplierPriceModal(useSimulationStore.getState().equipmentCatalog[0]);
if (withHistory && params.has("open") && params.get("open") !== "offers") {
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const until = async <T,>(find: () => T | null | undefined) => {
    for (let i = 0; i < 100; i++) {
      const found = find();
      if (found) return found;
      await wait(50);
    }
    throw new Error("QA fixture: element not found");
  };
  const choose = (element: HTMLSelectElement | HTMLInputElement, value: string) => {
    const proto = element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(element, value);
    element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  };
  const buttonWith = (text: string, root: ParentNode = document) =>
    [...root.querySelectorAll("button")].find((button) => button.textContent?.trim() === text);
  void (async () => {
    useSimulationStore.getState().openSupplierPriceModal(useSimulationStore.getState().equipmentCatalog[0]);
    (await until(() => buttonWith("Historial"))).click();
    const bar = await until(() => document.querySelector<HTMLElement>("[data-history-filters]"));
    const [period] = bar.querySelectorAll("select");
    if (params.has("from") || params.has("to")) {
      choose(period, "custom");
      await wait(100);
      const [from, to] = [...bar.querySelectorAll<HTMLInputElement>('input[type="date"]')];
      if (params.get("from")) choose(from, params.get("from")!);
      if (params.get("to")) choose(to, params.get("to")!);
    } else if (params.get("period")) choose(period, params.get("period")!);
    await wait(100);
    const type = params.get("type");
    if (type) buttonWith(type === "generic" ? "Genérico" : "Proveedor", bar)?.click();
    await wait(100);
    if (params.get("currency")) choose(bar.querySelectorAll("select")[1], params.get("currency")!);
    await wait(150);
    for (const name of params.getAll("supplier")) bar.querySelector<HTMLInputElement>(`input[type="checkbox"][value="${CSS.escape(name)}"]`)?.click();
  })();
}
