// Suite consolidada «Project edit». Cada sección es una suite original (su nombre) con todas sus comprobaciones; el kit
// restaura store, fetch y localStorage entre secciones.
import { isolateStore, section, suite } from './support/testKitB';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { resolveAssumptions } from '../../shared/assumptions';
import { readEquipment } from '../../shared/equipment';
import { gridConnectionFields } from '../../shared/gridConnection';
import { buildCatalogSelectionUpdate } from '../components/simulator/params/logic/catalogSelection';
import { createDockWriters, DOCK_COMMIT_OPTIONS } from '../components/simulator/params/logic/dockEdits';
import { kwpPricePatch, wattPricePatch, multiplierFromMarginInput } from '../components/simulator/params/logic/pricingSync';
import { createGroupActions } from '../components/simulator/params/sections/equipment/equipmentGroupModel';
import { newCustomDiscount, newCustomItem, itbisPatch, patchById } from '../components/simulator/params/sections/finance/quotationEdits';
import { bestSupplierPricingPatch, manualUnitPricePatch } from '../components/simulator/params/sections/pricing/supplierPricing';
import { planDistributorChange, planTariffChange, planApplyReference, loadProfileChange, daytimeSliderChange } from '../components/simulator/params/sections/rates/ratesLogic';
import { fixedChargeTierBasisOptions, settlementPriceOptions } from '../components/simulator/params/sections/rates/tariffPresentation';
import { EquipmentParamsSection } from '../components/simulator/sidebar/EquipmentParamsSection';
import { PricingParamsSection } from '../components/simulator/sidebar/PricingParamsSection';
import { DEFAULT_EQUIPMENT_CATALOG } from '../data/defaultEquipmentCatalog';
import { RD_PROVINCES } from '../data/rdProvinces';
import { sie007UpgradePatch } from '../domain/netMeteringUpgrade';
import { applyProjectEdit, type ProjectEdit } from '../domain/projectEdit';
import { applyProjectEdits, editsFromPatch, projectEditMetrics, type ProjectFieldEdit } from '../domain/projectEditTransaction';
import { DOCK_NON_FIELD_ANCHORS, PROJECT_FIELDS, UNREGISTERED_SIMULATOR_CONTROLS, concretePath, findProjectField, readProjectField, type ProjectFieldDefinition } from '../domain/projectFields';
import { calculateProjectFinancialSummary } from '../engine/financeEngine';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { calculateRecommendedPanelCount } from '../engine/solarEngine';
import { legacySectionPatches, legacyPatchesResult, planFacadeCommit } from '../features/agentTools/proposeProjectUpdateFacade';
import { executeAgentTool } from '../features/agentTools/registry';
import { assistantOwner } from '../features/assistant/tools';
import { DEFAULT_AGENT_POLICY } from '../store/slices/agentSlice';
import { EMPTY_UNDO_HISTORY } from '../store/undo/projectUndoJournal';
import { useSimulationStore as store, useSimulationStore } from '../store/useSimulationStore';
import type { ProjectSimulation, SystemSpecs } from '../types';
import type { EquipmentSupplierPrice, SolarEquipmentItem } from '../types/equipment';
import { editEquipmentGroup } from '../utils/equipmentGroups';
import { probeStore, settleUndoDebounce } from './support/storeProbe';

const done = suite('Project edit');
isolateStore(useSimulationStore);

await section('ProjectEdit', async () => {
  /**
   * Edición de proyecto (ADR 0004). La misma matriz de escenarios corre contra tres adaptadores:
   *  1. el store (`updateSpecs`, `updateRates`…): caracteriza el comportamiento que tenían las porciones antes del refactor;
   *  2. `applyProjectEdit` sin Zustand: la regla vive en un módulo puro;
   *  3. la transacción `applyProjectEdits` con el parche como ediciones por ruta y la validación del dock (F2a2): lo que
   *     escribe el dock por `commitProjectEdits` sigue las mismas reglas que la edición suelta.
   * Cada cambio de comportamiento pretendido lleva su expectativa anotada con la decisión que lo autoriza:
   *  (b) el precio de proveedor pasa por la misma ruta que cualquier edición (deshacer, autodimensionado, normalización);
   *  (c) mirar un proyecto nunca escribe: las reglas del catálogo corren en la siguiente edición real.
   */
  // ── Datos de prueba ─────────────────────────────────────────────────────────────────────────
  type Edit = ProjectEdit;
  const offer = (id: string, supplierName: string, priceUSD: number): EquipmentSupplierPrice => ({ id, supplierName, priceUSD, updatedAt: '2026-01-01' });
  const item = (extra: Partial<SolarEquipmentItem> & Pick<SolarEquipmentItem, 'id' | 'type' | 'displayName'>): SolarEquipmentItem =>
    ({ brand: 'B', modelSeries: 'M', createdAt: '2026-01-01', updatedAt: '2026-01-01', ...extra }) as SolarEquipmentItem;
  const CATALOG: SolarEquipmentItem[] = [
    item({ id: 'p-a', type: 'panel', displayName: 'Panel A 550W', powerW: 550, efficiencyPct: 21.5, supplierPrices: [offer('sp-a1', 'Alfa', 100)] }),
    item({ id: 'p-b', type: 'panel', displayName: 'Panel B 700W', powerW: 700, efficiencyPct: 22.4, supplierPrices: [offer('sp-b1', 'Beta', 130)] }),
    item({ id: 'p-c', type: 'panel', displayName: 'Panel C 600W', powerW: 600, supplierPrices: [offer('sp-c1', 'alfa ', 110)] }),
    item({ id: 'i-a', type: 'inverter', displayName: 'Inversor A 10K', powerKW: 10, supplierPrices: [offer('sp-ia', 'Alfa', 2500)] }),
    item({ id: 'b-a', type: 'battery', displayName: 'Batería A', capacityKWh: 10, dodPct: 90, batteryEfficiencyPct: 95, supplierPrices: [offer('sp-ba', 'Alfa', 2000)] }),
  ];
  const baseProject = (patch: (p: ProjectSimulation) => void = () => {}): ProjectSimulation => {
    const p = structuredClone(BENCHMARK_PROJECT);
    p.id = 'proj-edit-1';
    p.specs.autoCalculatePanels = true;
    patch(p);
    return p;
  };
  const withPrimary = (p: ProjectSimulation, kind: 'panel' | 'inverter' | 'battery', patch: Record<string, unknown>) => {
    p.specs = { ...p.specs, ...editEquipmentGroup(p.specs, kind, { type: 'update', index: 0, patch: patch as never }) };
  };
  const panelsOf = (p: ProjectSimulation) => readEquipment(p.specs).panels;
  const countOf = (p: ProjectSimulation) => panelsOf(p)[0].count;
  /** Cantidad que recomienda el motor para el estado del proyecto (la fuente de verdad del autodimensionado). */
  const expectedCount = (p: ProjectSimulation, overrides: { province?: string; monthly?: number[]; coverage?: number } = {}) =>
    calculateRecommendedPanelCount(
      overrides.province ?? p.client.province,
      overrides.monthly ?? p.monthlyConsumption,
      panelsOf(p)[0].powerW,
      overrides.coverage ?? resolveAssumptions(p).targetCoveragePct,
      resolveAssumptions(p).systemLossesPct,
      p.client.customMonthlyHSP
    ).recommendedPanelCount;
  // ── Adaptadores ─────────────────────────────────────────────────────────────────────────────
  type Apply = (project: ProjectSimulation, edit: Edit, catalog?: SolarEquipmentItem[]) => ProjectSimulation;
  /** Porciones del store: se instala el proyecto activo, se llama al método público y se lee el resultado. */
  const viaStore: Apply = (project, edit, catalog = CATALOG) => {
    const original = store.getState();
    try {
      store.setState({ projects: [structuredClone(project)], activeProjectId: project.id, equipmentCatalog: catalog });
      const s = store.getState();
      if (edit.kind === 'specs') s.updateSpecs(edit.patch);
      else if (edit.kind === 'rates') s.updateRates(edit.patch);
      else if (edit.kind === 'client') s.updateClient(edit.patch);
      else if (edit.kind === 'financials') s.updateFinancials(edit.patch);
      else if (edit.kind === 'supplierPrice') s.applySupplierPriceToProject(edit.equipmentType, edit.supplierPrice, edit.equipmentItem);
      else s.setMonthlyConsumption(edit.monthlyConsumption, edit.lockAutoPanels);
      return store.getState().projects[0];
    } finally {
      store.setState(original, true);
    }
  };
  /** `applyProjectEdit` sin Zustand; además comprueba que no muta el proyecto de entrada. */
  const viaModule: Apply = (project, edit, catalog = CATALOG) => {
    const frozen = structuredClone(project);
    const next = applyProjectEdit(project, edit, { equipmentCatalog: catalog });
    assert.deepEqual(project, frozen, 'applyProjectEdit no muta el proyecto de entrada');
    return next;
  };
  /**
   * La transacción con el parche de la edición como lote por ruta (lo que hace el dock). El precio de proveedor y el consumo
   * con `lockAutoPanels` no son rutas: siguen por `applyProjectEdit` (registro, UNREGISTERED_SIMULATOR_CONTROLS).
   */
  const viaTransaction: Apply = (project, edit, catalog = CATALOG) => {
    if (edit.kind === 'supplierPrice' || (edit.kind === 'consumption' && edit.lockAutoPanels)) return viaModule(project, edit, catalog);
    const edits = edit.kind === 'consumption' ? [{ path: 'monthlyConsumption', value: edit.monthlyConsumption }] : editsFromPatch(edit.kind, edit.patch);
    const frozen = structuredClone(project);
    const result = applyProjectEdits(project, edits, { equipmentCatalog: catalog }, { validation: 'dock' });
    assert.deepEqual(project, frozen, 'applyProjectEdits no muta el proyecto de entrada');
    if (!result.ok) throw new Error(`la transacción rechazó ${JSON.stringify(edits)}: ${JSON.stringify(result.errors)}`);
    return result.project;
  };
  // ── Matriz de escenarios ────────────────────────────────────────────────────────────────────
  function runMatrix(apply: Apply, label: string) {
    const t = (name: string) => `${label}: ${name}`;
    { // Autodimensionado al editar specs: un parámetro que afecta la producción recalcula la cantidad.
      const p = baseProject();
      withPrimary(p, 'panel', { count: 5 }); // cantidad desfasada a propósito
      const next = apply(p, { kind: 'specs', patch: { systemLosses: 10 } });
      const reference = { ...p, specs: { ...p.specs, systemLosses: 10 } };
      assert.equal(countOf(next), expectedCount(reference), t('specs con autocálculo recalcula la cantidad'));
      assert.notEqual(countOf(next), 5, t('la prueba distingue la cantidad recalculada'));
      assert.equal(next.specs.autoCalculatePanels, true, t('el autocálculo sigue activo'));
    }
    { // Sin autocálculo no se toca la cantidad.
      const p = baseProject((q) => { q.specs.autoCalculatePanels = false; });
      const next = apply(p, { kind: 'specs', patch: { systemLosses: 10 } });
      assert.equal(countOf(next), countOf(p), t('sin autocálculo la cantidad queda'));
      assert.equal(next.specs.autoCalculatePanels, false);
    }
    { // Una cantidad manual (grupo principal) apaga el autocálculo y se respeta.
      const p = baseProject();
      const next = apply(p, { kind: 'specs', patch: editEquipmentGroup(p.specs, 'panel', { type: 'update', index: 0, patch: { count: 33 } }) });
      assert.equal(countOf(next), 33, t('la cantidad manual se respeta'));
      assert.equal(next.specs.autoCalculatePanels, false, t('la cantidad manual apaga el autocálculo'));
    }
    { // Encender el autocálculo explícitamente recalcula; apagarlo explícitamente no toca la cantidad.
      const p = baseProject((q) => { q.specs.autoCalculatePanels = false; });
      withPrimary(p, 'panel', { count: 5 });
      const on = apply(p, { kind: 'specs', patch: { autoCalculatePanels: true } });
      assert.equal(on.specs.autoCalculatePanels, true);
      assert.equal(countOf(on), expectedCount(p), t('encender el autocálculo recalcula'));
      const off = apply(baseProject(), { kind: 'specs', patch: { autoCalculatePanels: false } });
      assert.equal(off.specs.autoCalculatePanels, false);
      assert.equal(countOf(off), countOf(baseProject()), t('apagarlo conserva la cantidad'));
    }
    { // Con varios grupos de paneles el conteo no se autocalcula.
      const p = baseProject();
      p.specs = { ...p.specs, ...editEquipmentGroup(p.specs, 'panel', { type: 'add', item: { id: 'extra', brandModel: 'Otro', powerW: 500, count: 4, unitPriceUSD: 90 } as never }) };
      const next = apply(p, { kind: 'specs', patch: { systemLosses: 12 } });
      assert.deepEqual(panelsOf(next).map((g) => g.count), panelsOf(p).map((g) => g.count), t('varios grupos: sin recomendación'));
    }
    { // Tarifas: solo la cobertura objetivo recalcula.
      const p = baseProject();
      withPrimary(p, 'panel', { count: 77 });
      const other = apply(p, { kind: 'rates', patch: { energyCostPerKWh: 0.31 } });
      assert.equal(countOf(other), 77, t('otra tarifa no recalcula'));
      assert.equal(other.rates.energyCostPerKWh, 0.31);
      const coverage = apply(p, { kind: 'rates', patch: { targetCoveragePct: 60 } });
      assert.equal(countOf(coverage), expectedCount(p, { coverage: 60 }), t('la cobertura recalcula'));
      const zero = apply(p, { kind: 'rates', patch: { targetCoveragePct: 0 } });
      assert.equal(countOf(zero), expectedCount(p, { coverage: 95 }), t('cobertura 0 dimensiona con el valor resuelto, no con 1 %'));
    }
    { // Cliente: solo el cambio de provincia recalcula; el contacto se refleja en la personalización.
      const p = baseProject();
      withPrimary(p, 'panel', { count: 77 });
      const name = apply(p, { kind: 'client', patch: { name: 'Otro nombre' } });
      assert.equal(countOf(name), 77, t('otro dato del cliente no recalcula'));
      const province = apply(p, { kind: 'client', patch: { province: 'Santiago' } });
      assert.equal(countOf(province), expectedCount(p, { province: 'Santiago' }), t('la provincia recalcula'));
      assert.notEqual(expectedCount(p, { province: 'Santiago' }), expectedCount(p), 'la prueba distingue provincias');
      const contact = apply(p, { kind: 'client', patch: { contactPhone: '809-555-0100', contactPerson: 'Ana', contactEmail: 'ana@example.com' } });
      assert.deepEqual([contact.customization?.clientPhone, contact.customization?.contactName, contact.customization?.clientEmail], ['809-555-0100', 'Ana', 'ana@example.com'], t('el contacto se refleja en el documento'));
    }
    { // Consumo: recalcula con autocálculo; con `lockAutoPanels` lo apaga y conserva la cantidad.
      const p = baseProject((q) => { q.aiSource = { consumptionSource: 'theoretical' } as never; });
      withPrimary(p, 'panel', { count: 77 });
      const monthly = Array(12).fill(4000);
      const auto = apply(p, { kind: 'consumption', monthlyConsumption: monthly });
      assert.equal(countOf(auto), expectedCount(p, { monthly }), t('el consumo recalcula'));
      assert.deepEqual(auto.monthlyConsumption, monthly);
      assert.equal(auto.aiSource?.consumptionSource, 'estimated', t('un consumo teórico editado pasa a estimado'));
      const locked = apply(p, { kind: 'consumption', monthlyConsumption: monthly, lockAutoPanels: true });
      assert.equal(countOf(locked), 77, t('lockAutoPanels conserva la cantidad'));
      assert.equal(locked.specs.autoCalculatePanels, false, t('lockAutoPanels apaga el autocálculo'));
      const manual = apply(baseProject((q) => { q.specs.autoCalculatePanels = false; }), { kind: 'consumption', monthlyConsumption: monthly });
      assert.equal(countOf(manual), countOf(baseProject()), t('sin autocálculo el consumo no toca la cantidad'));
      const negative = apply(p, { kind: 'consumption', monthlyConsumption: [-5, ...Array(11).fill(100)] });
      assert.equal(negative.monthlyConsumption[0], 0, t('el consumo negativo se lleva a 0'));
    }
    { // Proveedor del modelo principal: se suelta si el modelo nuevo no lo cotiza.
      const p = baseProject();
      withPrimary(p, 'panel', { brandModel: 'Panel A 550W', powerW: 550, catalogItemId: 'p-a', selectedSupplierInfo: { supplierName: 'Alfa', priceUSD: 100, updatedAt: '2026-01-01', supplierPriceId: 'sp-a1' } });
      const toB = apply(p, { kind: 'specs', patch: editEquipmentGroup(p.specs, 'panel', { type: 'update', index: 0, patch: { brandModel: 'Panel B 700W' } }) });
      assert.equal(panelsOf(toB)[0].selectedSupplierInfo, undefined, t('Beta no cotiza el modelo nuevo: se suelta Alfa'));
      const toC = apply(p, { kind: 'specs', patch: editEquipmentGroup(p.specs, 'panel', { type: 'update', index: 0, patch: { brandModel: 'Panel C 600W' } }) });
      assert.equal(panelsOf(toC)[0].selectedSupplierInfo?.supplierName, 'Alfa', t('el nombre del proveedor se compara sin mayúsculas ni espacios'));
      const chosen = apply(p, { kind: 'specs', patch: editEquipmentGroup(p.specs, 'panel', { type: 'update', index: 0, patch: { brandModel: 'Panel B 700W', selectedSupplierInfo: { supplierName: 'Beta', priceUSD: 130, updatedAt: '2026-01-01', supplierPriceId: 'sp-b1' } } }) });
      assert.equal(panelsOf(chosen)[0].selectedSupplierInfo?.supplierName, 'Beta', t('si la edición elige proveedor, se conserva'));
      const same = apply(p, { kind: 'specs', patch: { systemLosses: 11 } });
      assert.equal(panelsOf(same)[0].selectedSupplierInfo?.supplierName, 'Alfa', t('sin cambio de modelo el proveedor queda'));
      // Con el catálogo sin cargar (vacío) no se sabe quién cotiza el modelo nuevo: el proveedor se conserva.
      const unloaded = apply(p, { kind: 'specs', patch: editEquipmentGroup(p.specs, 'panel', { type: 'update', index: 0, patch: { brandModel: 'Panel B 700W' } }) }, []);
      assert.equal(panelsOf(unloaded)[0].selectedSupplierInfo?.supplierName, 'Alfa', t('con el catálogo vacío el cambio de modelo conserva el proveedor'));
    }
    { // Sobrescrituras financieras manuales: solo sobreviven en el caso de referencia auditado.
      const stale = { customITBISSavedUSD: 10, customLey5707CreditUSD: 20, customCostUSD: 30 };
      const p = baseProject((q) => { q.financials = { ...q.financials, ...stale }; });
      for (const edit of [{ kind: 'financials', patch: { discountRatePct: 12 } }, { kind: 'specs', patch: { systemLosses: 11 } }] as Edit[]) {
        const next = apply(p, edit);
        assert.deepEqual([next.financials.customITBISSavedUSD, next.financials.customLey5707CreditUSD, next.financials.customCostUSD], [undefined, undefined, undefined], t(`${edit.kind}: se limpian las sobrescrituras`));
      }
      const benchmark = baseProject((q) => { q.id = 'benchmark-centro-medico'; q.financials = { ...q.financials, ...stale }; });
      for (const edit of [{ kind: 'financials', patch: { discountRatePct: 12 } }, { kind: 'specs', patch: { systemLosses: 11 } }] as Edit[]) {
        const next = apply(benchmark, edit);
        assert.deepEqual([next.financials.customITBISSavedUSD, next.financials.customLey5707CreditUSD, next.financials.customCostUSD], [10, 20, 30], t(`${edit.kind}: el caso de referencia las conserva`));
      }
      const rates = apply(p, { kind: 'rates', patch: { energyCostPerKWh: 0.4 } });
      assert.equal(rates.financials.customCostUSD, 30, t('una edición de tarifas no toca las finanzas'));
    }
    { // Baterías: activar el almacenamiento fija una cantidad entera positiva.
      const p = baseProject((q) => { q.specs.hasBattery = false; });
      withPrimary(p, 'battery', { count: 0 });
      const next = apply(p, { kind: 'specs', patch: { hasBattery: true } });
      assert.equal(next.specs.hasBattery, true);
      assert.equal(readEquipment(next.specs).batteries[0].count, 1, t('activar la batería la deja en 1 como mínimo'));
    }
  }
  runMatrix(viaStore, 'store');
  runMatrix(viaModule, 'módulo');
  runMatrix(viaTransaction, 'transacción');
  // ── Precio de proveedor aplicado desde el catálogo ──────────────────────────────────────────
  function runSupplierPriceMatrix(apply: Apply, label: string) {
    const t = (name: string) => `${label}: ${name}`;
    const priceEdit = (equipmentType: 'panel' | 'inverter' | 'battery', equipmentItem: SolarEquipmentItem): Edit =>
      ({ kind: 'supplierPrice', equipmentType, supplierPrice: equipmentItem.supplierPrices![0], equipmentItem });
    { // Batería: el precio activa el almacenamiento y trae la identidad, el DOD y la eficiencia del catálogo.
      const p = baseProject((q) => { q.specs.hasBattery = false; q.financials = { ...q.financials, customCostUSD: 30 }; });
      const next = apply(p, priceEdit('battery', CATALOG[4]));
      const group = readEquipment(next.specs).batteries[0];
      assert.equal(next.specs.hasBattery, true, t('el precio de una batería activa el almacenamiento'));
      assert.deepEqual(
        [group.catalogItemId, group.brandModel, group.capacityKWh, group.unitPriceUSD, group.dodPct, group.efficiencyPct],
        ['b-a', 'Batería A', 10, 2000, 90, 95],
        t('el grupo principal toma identidad, capacidad, precio, DOD y eficiencia del catálogo')
      );
      assert.deepEqual(group.selectedSupplierInfo, { supplierName: 'Alfa', priceUSD: 2000, updatedAt: '2026-01-01', supplierPriceId: 'sp-ba' });
      assert.equal(next.financials.customCostUSD, undefined, t('se limpian las sobrescrituras financieras'));
    }
    { // Panel sin `equipmentItem`: el equipo se busca en el catálogo por el id del precio; la eficiencia del equipo se copia.
      const p = baseProject((q) => { q.specs.autoCalculatePanels = false; });
      const next = apply(p, { kind: 'supplierPrice', equipmentType: 'panel', supplierPrice: CATALOG[1].supplierPrices![0] });
      const group = readEquipment(next.specs).panels[0];
      assert.deepEqual([group.catalogItemId, group.powerW, group.unitPriceUSD, group.selectedSupplierInfo?.supplierPriceId], ['p-b', 700, 130, 'sp-b1'], t('equipo hallado por el id del precio'));
      assert.equal(next.specs.panelEfficiency, 22.4, t('la eficiencia del módulo se copia al proyecto'));
      assert.equal(countOf(next), countOf(p), t('sin autocálculo la cantidad no cambia'));
    }
    { // Decisión (b): el precio es una edición más. Con autocálculo y un modelo de otra potencia, la cantidad se recalcula.
      // (Antes rodeaba `updateActiveProject`: el modelo pasaba de 620 W a 700 W y la cantidad se quedaba en 38.)
      const p = baseProject();
      const next = apply(p, priceEdit('panel', CATALOG[1]));
      assert.equal(panelsOf(next)[0].powerW, 700);
      assert.equal(next.specs.autoCalculatePanels, true);
      const withNewPower = { ...p, specs: { ...p.specs, ...editEquipmentGroup(p.specs, 'panel', { type: 'update', index: 0, patch: { powerW: 700 } }) } };
      assert.equal(countOf(next), expectedCount(withNewPower), t('(b) la cantidad se recalcula con la potencia del modelo nuevo'));
      assert.notEqual(countOf(next), countOf(p), t('la prueba distingue la cantidad previa'));
    }
    { // Decisión (b): con autocálculo, el precio de otro tipo de equipo deja la cantidad en el valor que recomienda el motor.
      const p = baseProject();
      const next = apply(p, priceEdit('inverter', CATALOG[3]));
      assert.equal(readEquipment(next.specs).inverters[0].unitPriceUSD, 2500);
      assert.equal(countOf(next), expectedCount(p), t('(b) la cantidad sigue siendo la recomendada'));
    }
  }
  runSupplierPriceMatrix(viaStore, 'store');
  runSupplierPriceMatrix(viaModule, 'módulo');
  // ── Reconciliación con el catálogo (decisión c): corre en la siguiente edición, nunca al mirar ─────
  {
    const stale = () => baseProject((q) => {
      q.specs.autoCalculatePanels = false;
      withPrimary(q, 'panel', { brandModel: 'Panel A 550W', powerW: 600, selectedSupplierInfo: { supplierName: 'Ghost', priceUSD: 1, updatedAt: '2026-01-01' } });
      withPrimary(q, 'inverter', { brandModel: 'Inversor A 10K', powerKW: 8 });
    });
    const primary = (p: ProjectSimulation) => ({ panel: panelsOf(p)[0], inverter: readEquipment(p.specs).inverters[0] });
    for (const [label, edit] of [
      ['specs', { kind: 'specs', patch: { systemLosses: 11 } }],
      ['rates', { kind: 'rates', patch: { energyCostPerKWh: 0.3 } }],
      ['client', { kind: 'client', patch: { name: 'Otro' } }],
      ['consumption', { kind: 'consumption', monthlyConsumption: Array(12).fill(900) }],
    ] as [string, Edit][]) {
      const next = viaModule(stale(), edit);
      assert.equal(primary(next).panel.powerW, 550, `(c) ${label}: el panel toma la potencia del catálogo en la siguiente edición`);
      assert.equal(primary(next).inverter.powerKW, 10, `(c) ${label}: el inversor toma la potencia del catálogo`);
      assert.equal(primary(next).panel.selectedSupplierInfo, undefined, `(c) ${label}: se suelta el proveedor que ningún panel del catálogo cotiza`);
      assert.deepEqual(viaStore(stale(), edit).specs, next.specs, `(c) ${label}: el store aplica la misma reconciliación`);
    }
    { // Las finanzas no tocan las specs: la reconciliación no corre.
      const next = viaModule(stale(), { kind: 'financials', patch: { discountRatePct: 12 } });
      assert.equal(primary(next).panel.powerW, 600);
    }
    { // Lo que la propia edición fijó se respeta: una potencia manual o un proveedor elegido no se revierten en el acto.
      const manual = viaModule(stale(), { kind: 'specs', patch: editEquipmentGroup(stale().specs, 'panel', { type: 'update', index: 0, patch: { powerW: 580 } }) });
      assert.equal(primary(manual).panel.powerW, 580, '(c) la potencia escrita por la edición no se revierte');
      const chosen = viaModule(stale(), { kind: 'specs', patch: editEquipmentGroup(stale().specs, 'panel', { type: 'update', index: 0, patch: { selectedSupplierInfo: { supplierName: 'Nuevo', priceUSD: 5, updatedAt: '2026-01-01' } } }) });
      assert.equal(primary(chosen).panel.selectedSupplierInfo?.supplierName, 'Nuevo', '(c) el proveedor elegido por la edición se conserva');
    }
    { // Un proveedor cotizado por algún equipo del tipo se conserva; modelos fuera del catálogo no se tocan.
      const quoted = baseProject((q) => withPrimary(q, 'panel', { selectedSupplierInfo: { supplierName: ' ALFA', priceUSD: 1, updatedAt: '2026-01-01' } }));
      assert.equal(primary(viaModule(quoted, { kind: 'rates', patch: { energyCostPerKWh: 0.3 } })).panel.selectedSupplierInfo?.supplierName, ' ALFA', '(c) el proveedor sigue cotizado por un panel del catálogo');
      const unknown = baseProject((q) => withPrimary(q, 'panel', { brandModel: 'Modelo ajeno', powerW: 480 }));
      assert.equal(primary(viaModule(unknown, { kind: 'rates', patch: { energyCostPerKWh: 0.3 } })).panel.powerW, 480, '(c) un modelo fuera del catálogo no se toca');
    }
    { // El proveedor se busca entre los equipos del mismo tipo: «Alfa» cotiza un inversor y una batería, no un panel ajeno.
      const ghosts = baseProject((q) => {
        withPrimary(q, 'panel', { selectedSupplierInfo: { supplierName: 'Ghost', priceUSD: 1, updatedAt: '2026-01-01' } });
        withPrimary(q, 'inverter', { selectedSupplierInfo: { supplierName: 'Ghost2', priceUSD: 2, updatedAt: '2026-01-01' } });
        withPrimary(q, 'battery', { selectedSupplierInfo: { supplierName: 'Alfa', priceUSD: 3, updatedAt: '2026-01-01' } });
      });
      const next = viaModule(ghosts, { kind: 'rates', patch: { energyCostPerKWh: 0.3 } });
      assert.deepEqual(
        [primary(next).panel.selectedSupplierInfo, primary(next).inverter.selectedSupplierInfo, readEquipment(next.specs).batteries[0].selectedSupplierInfo?.supplierName],
        [undefined, undefined, 'Alfa'],
        '(c) los proveedores sin oferta en el catálogo salen; el que una batería del catálogo cotiza se queda'
      );
      const onlyPanelAlfa = [CATALOG[0]];
      const kept = viaModule(baseProject((q) => withPrimary(q, 'battery', { selectedSupplierInfo: { supplierName: 'Alfa', priceUSD: 3, updatedAt: '2026-01-01' } })), { kind: 'rates', patch: { energyCostPerKWh: 0.3 } }, onlyPanelAlfa);
      assert.equal(readEquipment(kept.specs).batteries[0].selectedSupplierInfo, undefined, '(c) «Alfa» solo cotiza un panel: no basta para una batería');
    }
    { // Catálogo sin cargar (vacío): no hay con qué reconciliar; nada se toca.
      const next = viaModule(stale(), { kind: 'rates', patch: { energyCostPerKWh: 0.3 } }, []);
      assert.equal(primary(next).panel.powerW, 600);
      assert.equal(primary(next).panel.selectedSupplierInfo?.supplierName, 'Ghost');
    }
    { // La potencia corregida entra al autodimensionado de la misma edición.
      const auto = stale();
      auto.specs.autoCalculatePanels = true;
      const next = viaModule(auto, { kind: 'rates', patch: { targetCoveragePct: 80 } });
      const corrected = { ...auto, rates: { ...auto.rates, targetCoveragePct: 80 }, specs: { ...auto.specs, ...editEquipmentGroup(auto.specs, 'panel', { type: 'update', index: 0, patch: { powerW: 550 } }) } };
      assert.equal(countOf(next), expectedCount(corrected), '(c) el conteo se calcula con la potencia ya corregida');
    }
    { // Regla general (revisión de PR #101): con autocálculo, si la reconciliación cambió la potencia del panel principal en
      // CUALQUIER tipo de edición, la cantidad se recalcula; producción y finanzas no se mueven sin sostener la cobertura.
      const auto = () => { const p = stale(); p.specs.autoCalculatePanels = true; withPrimary(p, 'panel', { count: 5 }); return p; };
      const corrected = (patch: (p: ProjectSimulation) => void = () => {}) => {
        const p = auto();
        patch(p);
        p.specs = { ...p.specs, ...editEquipmentGroup(p.specs, 'panel', { type: 'update', index: 0, patch: { powerW: 550 } }) };
        return p;
      };
      for (const apply of [viaModule, viaStore]) {
        const label = apply === viaModule ? 'módulo' : 'store';
        const rates = apply(auto(), { kind: 'rates', patch: { energyCostPerKWh: 0.3 } });
        assert.equal(panelsOf(rates)[0].powerW, 550);
        assert.equal(countOf(rates), expectedCount(corrected()), `${label}: tarifa distinta de la cobertura: la potencia corregida recalcula`);
        assert.notEqual(countOf(rates), 5, 'la prueba distingue la cantidad desfasada');
        const client = apply(auto(), { kind: 'client', patch: { name: 'Otro' } });
        assert.equal(countOf(client), expectedCount(corrected()), `${label}: dato del cliente distinto de la provincia: recalcula`);
        const consumption = apply(auto(), { kind: 'consumption', monthlyConsumption: Array(12).fill(900) });
        assert.equal(countOf(consumption), expectedCount(corrected(), { monthly: Array(12).fill(900) }), `${label}: consumo con la potencia corregida`);
        // Financieras: no tocan las specs ni reconcilian; la potencia desfasada y la cantidad se quedan como estaban.
        const financials = apply(auto(), { kind: 'financials', patch: { discountRatePct: 12 } });
        assert.deepEqual([panelsOf(financials)[0].powerW, countOf(financials)], [600, 5], `${label}: finanzas no reconcilia ni recalcula`);
        // Sin autocálculo la potencia se corrige y la cantidad manual se respeta.
        const manual = auto();
        manual.specs.autoCalculatePanels = false;
        const kept = apply(manual, { kind: 'rates', patch: { energyCostPerKWh: 0.3 } });
        assert.deepEqual([panelsOf(kept)[0].powerW, countOf(kept)], [550, 5], `${label}: sin autocálculo la cantidad manual se respeta`);
        // Otras entradas del dimensionamiento: HSP propio del cliente (el de los meses) recalcula; sin cambio de entradas, no.
        const hsp = apply(baseProject((q) => withPrimary(q, 'panel', { count: 77 })), { kind: 'client', patch: { customMonthlyHSP: Array(12).fill(3) } });
        assert.equal(countOf(hsp), expectedCount({ ...baseProject(), client: { ...baseProject().client, customMonthlyHSP: Array(12).fill(3) } }), `${label}: un HSP propio recalcula`);
        const same = apply(baseProject((q) => withPrimary(q, 'panel', { count: 77 })), { kind: 'rates', patch: { energyCostPerKWh: 0.3 } });
        assert.equal(countOf(same), 77, `${label}: sin cambio de entradas de dimensionamiento no se recalcula`);
      }
    }
  }
  // ── Mirar no escribe (decisión c) y deshacer (decisión b): contra el store ───────────────────
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const UNDO_DEBOUNCE_MS = 700; // el diario agrupa las ediciones seguidas en una ventana de 600 ms
  const undoSteps = () => store.getState().undoHistory.journals[store.getState().activeProjectId]?.undo.length ?? 0;
  /** Instala `project` como activo con el historial de deshacer vacío, ejecuta `body` y restaura el store. */
  async function inStore<T>(project: ProjectSimulation, body: () => Promise<T>): Promise<T> {
    await wait(UNDO_DEBOUNCE_MS); // deja correr el temporizador de deshacer de la prueba anterior
    const original = store.getState();
    try {
      store.setState({ projects: [structuredClone(project)], activeProjectId: project.id, equipmentCatalog: CATALOG, undoHistory: EMPTY_UNDO_HISTORY, canUndo: false, canRedo: false });
      store.getState().setActiveProject(project.id, 'simulator'); // abrir la propuesta: inicia la base del historial
      return await body();
    } finally {
      store.setState(original, true);
    }
  }
  /** Ejecuta los efectos que registran los componentes al renderizarse (el render estático no los corre). */
  function renderAndRunEffects(render: () => void): number {
    const patched = React as unknown as Record<'useEffect' | 'useLayoutEffect', unknown>;
    const originals = { useEffect: patched.useEffect, useLayoutEffect: patched.useLayoutEffect };
    const effects: Array<() => unknown> = [];
    patched.useEffect = patched.useLayoutEffect = (fn: () => unknown) => { effects.push(fn); };
    try { render(); } finally { Object.assign(patched, originals); }
    effects.forEach((run) => run());
    return effects.length;
  }
  async function main() {
    { // Decisión (c): abrir una propuesta con datos desfasados del catálogo y montar el dock no escribe nada.
      const stale = baseProject((q) => {
        q.id = 'proj-edit-view';
        q.specs.autoCalculatePanels = false;
        withPrimary(q, 'panel', { brandModel: 'Panel A 550W', powerW: 600, selectedSupplierInfo: { supplierName: 'Ghost', priceUSD: 1, updatedAt: '2026-01-01' } });
        withPrimary(q, 'inverter', { brandModel: 'Inversor A 10K', powerKW: 8 });
      });
      await inStore(stale, async () => {
        let autoSyncCalls = 0;
        store.setState({ triggerAutoSync: () => { autoSyncCalls += 1; } });
        const before = store.getState();
        const project = before.projects[0];
        const summary = calculateProjectFinancialSummary(project);
        const effectCount = renderAndRunEffects(() => {
          const { updateSpecs } = store.getState();
          renderToStaticMarkup(React.createElement(EquipmentParamsSection, { project, summary, updateSpecs } as never));
          renderToStaticMarkup(React.createElement(PricingParamsSection, { project, summary, updateSpecs } as never));
        });
        assert.ok(effectCount >= 0);
        await wait(UNDO_DEBOUNCE_MS);
        const after = store.getState();
        assert.equal(after.projects, before.projects, '(c) ver el proyecto no escribe: el arreglo de proyectos es el mismo');
        assert.equal(after.projects[0], project, '(c) ni reemplaza la propuesta');
        assert.equal(autoSyncCalls, 0, '(c) ni dispara sincronización');
        assert.equal(after.undoHistory, before.undoHistory, '(c) ni registra deshacer');
        assert.equal(undoSteps(), 0, 'solo la base que siembra abrir la propuesta, sin pasos');
        after.setActiveProject(project.id, 'simulator'); // reabrir la misma propuesta
        await wait(UNDO_DEBOUNCE_MS);
        assert.equal(undoSteps(), 0, '(c) reabrir la misma propuesta tampoco agrega entradas de deshacer');
        assert.equal(store.getState().canUndo, false);
        // La siguiente edición real sí reconcilia con el catálogo.
        after.updateRates({ energyCostPerKWh: 0.3 });
        const edited = store.getState().projects[0];
        assert.equal(panelsOf(edited)[0].powerW, 550, '(c) la siguiente edición real corrige la potencia');
        assert.equal(panelsOf(edited)[0].selectedSupplierInfo, undefined, '(c) y suelta el proveedor huérfano');
      });
    }
    { // Decisión (b): aplicar un precio deja una entrada de deshacer y deshacer lo revierte.
      // (Antes: «aplicar un precio no deja entrada de deshacer».)
      const p = baseProject((q) => { q.id = 'proj-edit-undo'; });
      await inStore(p, async () => {
        assert.equal(undoSteps(), 0);
        store.getState().applySupplierPriceToProject('panel', CATALOG[1].supplierPrices![0], CATALOG[1]);
        assert.match(store.getState().saveFeedbackMessage ?? '', /Precio aplicado: Beta \(\$130 USD\)/, 'el mensaje de confirmación se conserva');
        await wait(UNDO_DEBOUNCE_MS);
        const applied = store.getState();
        assert.equal(undoSteps(), 1, '(b) el precio deja una entrada de deshacer');
        assert.equal(applied.canUndo, true);
        assert.equal(panelsOf(applied.projects[0])[0].selectedSupplierInfo?.supplierName, 'Beta');
        applied.undo();
        const restored = store.getState().projects[0];
        assert.equal(panelsOf(restored)[0].selectedSupplierInfo, undefined, '(b) deshacer quita el proveedor');
        assert.equal(panelsOf(restored)[0].powerW, 620);
        assert.equal(countOf(restored), 38, '(b) y devuelve la cantidad de paneles anterior');
        await wait(3100); // el mensaje de confirmación se limpia solo
        assert.equal(store.getState().saveFeedbackMessage, null, 'el mensaje se borra tras unos segundos');
      });
    }
    { // Revisión de PR #101 (ronda 2): el editor del documento y las herramientas de agente escriben los espejos del cliente
      // por la misma ruta que `updateClient`: reconcilian con el catálogo y autodimensionan; el texto y la personalización quedan intactos.
      const staleAuto = (id: string) => baseProject((q) => {
        q.id = id;
        withPrimary(q, 'panel', { brandModel: 'Panel A 550W', powerW: 600, count: 5, selectedSupplierInfo: { supplierName: 'Ghost', priceUSD: 1, updatedAt: '2026-01-01' } });
      });
      const reference = (id: string, patch: Partial<ProjectSimulation['client']>) => viaModule(staleAuto(id), { kind: 'client', patch });
      const run = async (id: string, action: (s: ReturnType<typeof store.getState>) => void) => inStore(staleAuto(id), async () => {
        action(store.getState());
        return store.getState().projects[0];
      });
      const phone = await run('doc-phone', (s) => s.setDocumentTexts({ 'client.phone': '809-555-0101', 'quotation.warranty.panel': '30 años' }));
      const expected = reference('doc-phone', { contactPhone: '809-555-0101' });
      assert.equal(panelsOf(phone)[0].powerW, 550, 'setDocumentTexts con un espejo del cliente reconcilia la potencia');
      assert.equal(panelsOf(phone)[0].selectedSupplierInfo, undefined, 'y suelta el proveedor huérfano');
      assert.equal(countOf(phone), countOf(expected), 'y recalcula la cantidad igual que updateClient');
      assert.notEqual(countOf(phone), 5);
      assert.equal(phone.client.contactPhone, '809-555-0101');
      assert.equal(phone.customization?.clientPhone, '809-555-0101', 'el espejo del documento queda intacto');
      assert.equal(phone.customization?.panelWarrantyText, '30 años', 'el texto del documento queda intacto');
      const custom = await run('doc-custom', (s) => s.updateDocumentCustomization({ clientEmail: 'a@b.com', contactName: 'Ana' }));
      assert.deepEqual([custom.client.contactEmail, custom.client.contactPerson, custom.customization?.clientEmail, custom.customization?.contactName], ['a@b.com', 'Ana', 'a@b.com', 'Ana']);
      assert.equal(panelsOf(custom)[0].powerW, 550, 'updateDocumentCustomization con un espejo del cliente reconcilia');
      assert.equal(countOf(custom), countOf(reference('doc-custom', { contactEmail: 'a@b.com', contactPerson: 'Ana' })), 'y recalcula como updateClient');
      // Una edición del documento que no toca el cliente (garantía, diseño, anexos) no es una edición de specs: no reconcilia.
      const textOnly = await run('doc-text', (s) => s.setDocumentTexts({ 'quotation.warranty.panel': '30 años' }));
      assert.deepEqual([panelsOf(textOnly)[0].powerW, countOf(textOnly)], [600, 5], 'solo texto: ni reconciliación ni autodimensionado');
      const customOnly = await run('doc-custom-only', (s) => s.updateDocumentCustomization({ themeId: 'x' } as never));
      assert.deepEqual([panelsOf(customOnly)[0].powerW, countOf(customOnly)], [600, 5], 'personalización sin espejos del cliente: no reconcilia');
      // Herramienta de agente sobre una propuesta que no está abierta: misma ruta, y deshacer devuelve también las specs.
      await wait(UNDO_DEBOUNCE_MS);
      const original = store.getState();
      try {
        const target = staleAuto('doc-tool');
        store.setState({ workspaceScope: 'local', projects: [baseProject((q) => { q.id = 'doc-open'; }), structuredClone(target)], activeProjectId: 'doc-open', equipmentCatalog: CATALOG, sessionGeneration: 0,
          agentPolicy: DEFAULT_AGENT_POLICY, agentActivity: [], pendingAgentActions: [],
          syncSettings: { ...store.getState().syncSettings, currentUser: null, authToken: null, autoSyncEnabled: false } });
        const ctx = { source: 'mcp' as const, owner: assistantOwner(), clientLabel: 'claude-code' };
        const applied = await executeAgentTool({ name: 'set_document_text', args: { proposalId: 'doc-tool', key: 'client.phone', text: '809-555-0202' } }, ctx);
        assert.equal(applied.status, 'applied', JSON.stringify(applied));
        const after = store.getState().projects.find((q) => q.id === 'doc-tool')!;
        assert.equal(panelsOf(after)[0].powerW, 550, 'set_document_text con un espejo del cliente reconcilia');
        assert.equal(countOf(after), countOf(reference('doc-tool', { contactPhone: '809-555-0202' })), 'y recalcula la cantidad');
        assert.equal(store.getState().undoAgentActivity(applied.activityId).success, true);
        const undone = store.getState().projects.find((q) => q.id === 'doc-tool')!;
        assert.deepEqual([panelsOf(undone)[0].powerW, countOf(undone), undone.client.contactPhone], [600, 5, target.client.contactPhone], 'deshacer devuelve cliente, personalización y specs');
        const warranty = await executeAgentTool({ name: 'set_document_text', args: { proposalId: 'doc-tool', key: 'quotation.warranty.panel', text: 'x' } }, ctx);
        assert.equal(warranty.status, 'applied');
        const textOnlyTool = store.getState().projects.find((q) => q.id === 'doc-tool')!;
        assert.deepEqual([panelsOf(textOnlyTool)[0].powerW, countOf(textOnlyTool)], [600, 5], 'texto sin espejo: la herramienta no toca las specs');
      } finally {
        store.setState(original, true);
      }
    }
  }
  await main();
});

// F2a2: transacción de edición de propuestas (ADR 0004, «Transacción»). Abre con la prueba que motivó la fase: el mismo
// lote de ediciones en cualquier orden da el mismo proyecto. Encadenar `applyProjectEdit` ingenuamente no lo cumple: la
// reconciliación con el catálogo y el redimensionado corren en cada paso contra el proyecto intermedio.
await section('ProjectEditTransaction', async () => {
  /** Resultado de la herramienta tal como lo leen estas suites (la unión del registro se estrecha por `status`; aquí ya se comprueba `activityId`). */
  const applyTool = (call: Parameters<typeof executeAgentTool>[0], ctx: Parameters<typeof executeAgentTool>[1]) => executeAgentTool(call, ctx) as Promise<{ status: string; activityId?: string; data?: any }>;
  // ── Datos ────────────────────────────────────────────────────────────────────────────────────
  const offer = (id: string, supplierName: string, priceUSD: number): EquipmentSupplierPrice => ({ id, supplierName, priceUSD, updatedAt: '2026-01-01' });
  const item = (extra: Partial<SolarEquipmentItem> & Pick<SolarEquipmentItem, 'id' | 'type' | 'displayName'>): SolarEquipmentItem =>
    ({ brand: 'B', modelSeries: 'M', createdAt: '2026-01-01', updatedAt: '2026-01-01', ...extra }) as SolarEquipmentItem;
  const CATALOG: SolarEquipmentItem[] = [
    item({ id: 'p-a', type: 'panel', displayName: 'Panel A 550W', powerW: 550, efficiencyPct: 21.5, supplierPrices: [offer('sp-a1', 'Alfa', 100)] }),
    item({ id: 'p-b', type: 'panel', displayName: 'Panel B 700W', powerW: 700, efficiencyPct: 22.4, supplierPrices: [offer('sp-b1', 'Beta', 130)] }),
    item({ id: 'i-a', type: 'inverter', displayName: 'Inversor A 10K', powerKW: 10, supplierPrices: [offer('sp-ia', 'Alfa', 2500)] }),
    item({ id: 'b-a', type: 'battery', displayName: 'Batería A', capacityKWh: 10, dodPct: 90, batteryEfficiencyPct: 95, supplierPrices: [offer('sp-ba', 'Alfa', 2000)] }),
  ];
  const ctx = { equipmentCatalog: CATALOG };
  /** Caso de referencia con el panel principal del catálogo (550 W), autodimensionado activo y sin baterías. */
  const baseProject = (id = 'tx-perm'): ProjectSimulation => {
    const p = structuredClone(BENCHMARK_PROJECT);
    p.id = id;
    p.specs = { ...p.specs, autoCalculatePanels: true, hasBattery: false };
    p.specs = { ...p.specs, ...editEquipmentGroup(p.specs, 'panel', { type: 'update', index: 0, patch: { brandModel: 'Panel A 550W', powerW: 550, catalogItemId: 'p-a' } }) };
    p.specs = { ...p.specs, ...editEquipmentGroup(p.specs, 'inverter', { type: 'update', index: 0, patch: { brandModel: 'Inversor A 10K', powerKW: 10, catalogItemId: 'i-a' } }) };
    return p;
  };
  const otherProvince = RD_PROVINCES.find((province) => province.name !== BENCHMARK_PROJECT.client.province && province.avgHSP !== RD_PROVINCES[0].avgHSP)!.name;
  const battery = { id: 'bat-1', catalogItemId: 'b-a', brandModel: 'Batería A', capacityKWh: 10, count: 2, unitPriceUSD: 2000, dodPct: 90, efficiencyPct: 95 };
  const months = [1100, 1050, 1200, 1300, 1400, 1500, 1550, 1500, 1400, 1300, 1200, 1100];
  /** Equipos, baterías, tarifa, consumo, provincia, cobertura y precio en un solo lote. */
  const BATCH: ProjectFieldEdit[] = [
    { path: 'specs.panels[0].powerW', value: 580 }, // potencia a mano sobre un modelo del catálogo (revisión, B2)
    { path: 'specs.batteries', value: [battery] }, // elegir batería exige «Incluir batería» = sí
    { path: 'rates.distributor', value: 'EDENORTE' },
    { path: 'rates.tariffCode', value: 'BTS1' },
    { path: 'monthlyConsumption', value: months },
    { path: 'specs.installationUnitPriceUSD', value: 150 },
    { path: 'specs.panels[0].unitPriceUSD', value: 120 },
    { path: 'rates.targetCoveragePct', value: 80 },
    { path: 'client.province', value: otherProvince },
    { path: 'specs.saleMarginMultiplier', value: 1.3 },
  ];
  /** Generador determinista (mulberry32) para muestrear permutaciones de forma reproducible. */
  function rng(seed: number) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function shuffled<T>(list: readonly T[], random: () => number): T[] {
    const copy = [...list];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }
  function permutations<T>(list: readonly T[]): T[][] {
    if (list.length <= 1) return [[...list]];
    return list.flatMap((head, i) => permutations([...list.slice(0, i), ...list.slice(i + 1)]).map((rest) => [head, ...rest]));
  }
  const sectionsJson = (p: ProjectSimulation) =>
    JSON.stringify({ client: p.client, specs: p.specs, rates: p.rates, financials: p.financials, monthlyConsumption: p.monthlyConsumption, customization: p.customization, aiSource: p.aiSource });
  /** JSON con las claves ordenadas: el orden de inserción de una clave nueva no es comportamiento (el lote se ordena por ruta). */
  const canonical = (value: unknown): string => JSON.stringify(value, (_key, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v));
  const ok = (result: ReturnType<typeof applyProjectEdits>) => {
    if (!result.ok) throw new Error(`lote rechazado: ${JSON.stringify(result.errors)}`);
    return result;
  };
  // ── 1. Independiente del orden ──────────────────────────────────────────────────────────────
  {
    // Por qué hace falta: el pliegue ingenuo de applyProjectEdit depende del orden. Potencia a mano y luego consumo vuelve
    // a la del catálogo (la reconciliación ve el valor intermedio como «no fijado por la edición»); al revés la conserva.
    const base = baseProject();
    const manualPower: ProjectEdit = { kind: 'specs', patch: editEquipmentGroup(base.specs, 'panel', { type: 'update', index: 0, patch: { powerW: 580 } }) };
    const consumption: ProjectEdit = { kind: 'consumption', monthlyConsumption: months };
    const fold = (list: ProjectEdit[]) => list.reduce((p, edit) => applyProjectEdit(p, edit, ctx), base);
    assert.equal(readEquipment(fold([manualPower, consumption]).specs).panels[0].powerW, 550, 'pliegue ingenuo: el consumo revierte la potencia fijada en el mismo lote');
    assert.equal(readEquipment(fold([consumption, manualPower]).specs).panels[0].powerW, 580, 'pliegue ingenuo: en el otro orden se conserva');
    const frozen = structuredClone(base);
    const reference = ok(applyProjectEdits(base, BATCH, ctx));
    assert.deepEqual(base, frozen, 'applyProjectEdits no muta la propuesta de entrada');
    const expected = sectionsJson(reference.project);
    const expectedChanges = JSON.stringify(reference.changes);
    const random = rng(20261127);
    const orders = [BATCH, [...BATCH].reverse(), ...BATCH.map((_, i) => [...BATCH.slice(i), ...BATCH.slice(0, i)]), ...Array.from({ length: 300 }, () => shuffled(BATCH, random))];
    for (const order of orders) {
      const result = ok(applyProjectEdits(base, order, ctx));
      assert.equal(sectionsJson(result.project), expected, 'el mismo lote en otro orden da el mismo proyecto');
      assert.equal(JSON.stringify(result.changes), expectedChanges, 'y el mismo diff');
    }
    // Lote más pequeño en TODAS sus permutaciones (5! = 120).
    const small = [BATCH[0], BATCH[1], BATCH[3], BATCH[4], BATCH[6]];
    const smallExpected = sectionsJson(ok(applyProjectEdits(base, small, ctx)).project);
    for (const order of permutations(small)) assert.equal(sectionsJson(ok(applyProjectEdits(base, order, ctx)).project), smallExpected);
    // Qué deja el lote: la potencia fijada se respeta, la batería activa el almacenamiento y la cantidad se redimensiona UNA vez
    // con los insumos finales (consumo, provincia, cobertura y potencia nuevos).
    const next = reference.project;
    const panel = readEquipment(next.specs).panels[0];
    assert.equal(panel.powerW, 580, 'la potencia fijada a mano no se revierte dentro de la misma transacción');
    assert.equal(panel.unitPriceUSD, 120);
    assert.equal(next.specs.hasBattery, true, 'elegir batería activa «Incluir batería»');
    assert.equal(next.specs.autoCalculatePanels, true);
    const recommended = calculateRecommendedPanelCount(otherProvince, months, 580, 80, resolveAssumptions(next).systemLossesPct, next.client.customMonthlyHSP).recommendedPanelCount;
    assert.equal(panel.count, recommended, 'redimensiona contra los insumos finales del lote');
    assert.equal(next.rates.distributor, 'EDENORTE');
    assert.equal(next.rates.tariffCode, 'BTS1');
    assert.deepEqual(next.monthlyConsumption, months);
    // Diff: antes → después, con etiqueta en español; las rutas que no pidió el lote salen como derivadas.
    const change = (path: string) => reference.changes.find((c) => c.path === path);
    assert.deepEqual(change('specs.hasBattery'), { path: 'specs.hasBattery', label: 'Incluir batería', before: false, after: true, derived: true });
    assert.equal(change('specs.panels[0].count')?.derived, true, 'la cantidad la cambió el autodimensionado');
    assert.equal(change('specs.panels[0].powerW')?.derived, false);
    assert.equal(change('rates.targetCoveragePct')?.before, BENCHMARK_PROJECT.rates.targetCoveragePct);
    assert.equal(change('rates.targetCoveragePct')?.after, 80);
    for (const c of reference.changes) assert.ok(c.label && c.label !== c.path, `${c.path} tiene etiqueta del registro`);
    assert.ok(reference.warnings.some((w) => w.includes('Incluir batería')), 'la dependencia resuelta se informa, no en silencio');
    // Resultados del motor antes y después, los que ya muestra la app.
    const metrics = applyProjectEdits(base, BATCH, ctx, { metrics: true });
    assert.ok(metrics.ok && metrics.metrics);
    const summary = (p: ProjectSimulation) => calculateProjectFinancialSummary(p);
    assert.equal(metrics.metrics.before.contractPriceUSD, summary(base).contractPriceUSD);
    assert.equal(metrics.metrics.after.contractPriceUSD, summary(next).contractPriceUSD);
    assert.equal(metrics.metrics.after.systemCapacityKWp, summary(next).systemCapacityKWp);
    assert.equal(metrics.metrics.after.paybackYears, summary(next).paybackYears);
    assert.equal(metrics.metrics.after.year1SavingsUSD, summary(next).year1SavingsUSD);
  }
  // ── 2. Validación: rechazo por ruta, todo o nada ────────────────────────────────────────────
  {
    const base = baseProject();
    const rejected = applyProjectEdits(base, [
      { path: 'rates.targetCoveragePct', value: 500 },
      { path: 'specs.inventado', value: 1 },
      { path: 'specs.hasBattery', value: 'sí' },
      { path: 'rates.distributor', value: 'EDEOESTE' },
      { path: 'specs.saleMarginMultiplier', value: 1.4 },
    ], ctx);
    assert.equal(rejected.ok, false, 'un solo error rechaza todo el lote');
    if (rejected.ok) throw new Error('unreachable');
    assert.deepEqual(rejected.errors.map((e) => e.path).sort(), ['rates.distributor', 'rates.targetCoveragePct', 'specs.hasBattery', 'specs.inventado'], 'la lista completa de errores, uno por ruta');
    for (const e of rejected.errors) assert.ok(e.message.length > 10, 'mensaje útil');
    assert.match(rejected.errors.find((e) => e.path === 'rates.targetCoveragePct')!.message, /Cobertura objetivo.*300/);
    assert.match(rejected.errors.find((e) => e.path === 'specs.inventado')!.message, /no existe|desconocida/i);
    const overlap = applyProjectEdits(base, [{ path: 'specs.panels', value: base.specs.panels }, { path: 'specs.panels[0].count', value: 3 }], ctx);
    assert.equal(overlap.ok, false, 'dos rutas que se pisan no se aplican en ningún orden');
    const duplicated = applyProjectEdits(base, [{ path: 'rates.targetCoveragePct', value: 80 }, { path: 'rates.targetCoveragePct', value: 90 }], ctx);
    assert.equal(duplicated.ok, false, 'la misma ruta con dos valores es ambigua');
    const readOnly = applyProjectEdits(base, [{ path: 'specs.panels[0].selectedSupplierInfo', value: { supplierName: 'X', priceUSD: 1 } }], ctx);
    assert.equal(readOnly.ok, false, 'lo que solo escriben las reglas no se edita por ruta');
    const missingGroup = applyProjectEdits(base, [{ path: 'specs.panels[4].count', value: 3 }], ctx);
    assert.equal(missingGroup.ok, false, 'un grupo que no existe');
    // Dependencias que no se activan solas: aplicar el cargo de la red exige el régimen SIE-007.
    const legacy = baseProject();
    legacy.rates = { ...legacy.rates, netMeteringRegime: 'legacy_retention' };
    const charge = applyProjectEdits(legacy, [{ path: 'rates.gridUseChargeDOPPerKWh', value: 1.2 }], ctx);
    assert.equal(charge.ok, false);
    assert.ok(applyProjectEdits(legacy, [{ path: 'rates.gridUseChargeDOPPerKWh', value: 1.2 }, { path: 'rates.netMeteringRegime', value: 'sie007_2026' }], ctx).ok, 'en el mismo lote que el régimen, sí');
    const contradiction = applyProjectEdits(base, [{ path: 'specs.batteries', value: [battery] }, { path: 'specs.hasBattery', value: false }], ctx);
    assert.equal(contradiction.ok, false, 'elegir batería y apagar el almacenamiento en el mismo lote es una contradicción');
    // Un lote vacío o sin efecto no es un error y no cambia nada. (Reescribir la cobertura no es «sin efecto»: como siempre,
    // fuerza el autodimensionado, y con la cantidad desfasada del caso de referencia la recalcula.)
    // (Las sobrescrituras manuales del caso auditado sí cambian: en otra propuesta toda edición financiera las suelta, y el
    // diff lo dice como derivado.)
    const stripped = applyProjectEdits(base, [{ path: 'financials.discountRatePct', value: base.financials.discountRatePct }], ctx);
    assert.ok(stripped.ok && stripped.changes.every((c) => c.derived && c.path.startsWith('financials.custom')));
    const noop = applyProjectEdits(stripped.project, [{ path: 'financials.discountRatePct', value: base.financials.discountRatePct }], ctx);
    assert.ok(noop.ok && noop.changes.length === 0);
    const empty = applyProjectEdits(base, [], ctx);
    assert.ok(empty.ok && empty.changes.length === 0 && empty.project === base || (empty.ok && sectionsJson(empty.project) === sectionsJson(base)));
  }
  // ── 3. La edición de la caracterización de F0, como un lote: mismo resultado del motor ───────
  const INITIAL_UPDATED_AT = '2026-01-01T00:00:00.000Z';
  const charProject = { ...structuredClone(BENCHMARK_PROJECT), id: 'edit-char', syncStatus: 'local_only' as const, updatedAt: INITIAL_UPDATED_AT, createdAt: INITIAL_UPDATED_AT };
  const defaultCatalog = structuredClone(DEFAULT_EQUIPMENT_CATALOG);
  const reset = (project: ProjectSimulation, policy = DEFAULT_AGENT_POLICY, catalog: SolarEquipmentItem[] = defaultCatalog) => {
    store.setState({
      appAssistantEnabled: true, workspaceScope: 'local', projects: [structuredClone(project)], activeProjectId: project.id, activeView: 'simulator',
      equipmentCatalog: structuredClone(catalog), deletedEquipmentIds: [], equipmentConflicts: {}, sessionGeneration: 0,
      agentPolicy: policy, agentActivity: [], pendingAgentActions: [], undoHistory: EMPTY_UNDO_HISTORY, canUndo: false, canRedo: false,
      syncSettings: { ...store.getState().syncSettings, currentUser: null, authToken: null, autoSyncEnabled: false },
    });
    store.getState().setActiveProject(project.id, 'simulator');
  };
  const active = () => store.getState().getActiveProject();
  const engine = () => {
    const s = store.getState().getFinancialSummary();
    return {
      systemCapacityKWp: s.systemCapacityKWp, annualProductionKWh: Math.round(s.annualProductionKWh * 10) / 10, energyCoveragePct: s.energyCoveragePct,
      contractPriceUSD: s.contractPriceUSD, netInvestmentUSD: s.netInvestmentUSD, year1SavingsUSD: s.year1SavingsUSD, paybackYears: s.paybackYears,
    };
  };
  const AFTER = { systemCapacityKWp: 5.9, annualProductionKWh: 9783.6, energyCoveragePct: 24.9, contractPriceUSD: 13410.18, netInvestmentUSD: 8637.88, year1SavingsUSD: 2108.17, paybackYears: 3.9 };
  {
    // Camino antiguo (sin confirmación) para tener el proyecto de referencia.
    reset(charProject, { ...DEFAULT_AGENT_POLICY, internal: { read: 'allow', draft: 'allow', guarded: 'allow' } });
    const panel = defaultCatalog.find((e) => e.type === 'panel')!;
    const inverter = defaultCatalog.find((e) => e.type === 'inverter')!;
    const legacy = await applyTool({ name: 'propose_project_update', args: { id: charProject.id, title: 'Equipos y tarifa', edits: [
      { section: 'specs', field: 'panels', valueJson: JSON.stringify([{ id: panel.id, count: 10, unitPriceUSD: 100 }]) },
      { section: 'specs', field: 'inverters', valueJson: JSON.stringify([{ id: inverter.id, count: 1, unitPriceUSD: 1500 }]) },
      { section: 'client', field: 'distributor', valueJson: '"EDENORTE"' },
      { section: 'client', field: 'tariffCode', valueJson: '"BTS1"' },
      { section: 'rates', field: 'distributor', valueJson: '"EDENORTE"' },
      { section: 'rates', field: 'tariffCode', valueJson: '"BTS1"' },
    ] } }, { source: 'app-assistant', owner: assistantOwner() });
    assert.ok(legacy.activityId);
    assert.deepEqual(engine(), AFTER);
    const viaLegacy = active();
    // El lote equivalente: los grupos como los arma la herramienta y la política automática de precios.
    const common = (e: SolarEquipmentItem, count: number, unitPriceUSD: number) => ({ id: e.id, count, unitPriceUSD, priceSource: 'manual', brandModel: e.displayName, weightKilos: e.weightKg });
    const batch: ProjectFieldEdit[] = [
      { path: 'specs.panels', value: [{ ...common(panel, 10, 100), powerW: panel.powerW, efficiencyPct: panel.efficiencyPct, tempCoeff: panel.tempCoeff, annualDegradation: panel.annualDegradation }] },
      { path: 'specs.inverters', value: [{ ...common(inverter, 1, 1500), powerKW: inverter.powerKW, efficiencyPct: inverter.maxEfficiencyPct }] },
      { path: 'specs.autoCalculatePanels', value: false },
      { path: 'specs.pricingMode', value: 'cost_matrix' },
      { path: 'specs.isDetailed', value: false },
      { path: 'client.distributor', value: 'EDENORTE' },
      { path: 'client.tariffCode', value: 'BTS1' },
      { path: 'rates.distributor', value: 'EDENORTE' },
      { path: 'rates.tariffCode', value: 'BTS1' },
      // F2b: un cambio de tarifa por ruta hace lo mismo que el dock (precio de referencia con su fila y perfil recomendado).
      // El camino antiguo del asistente conservaba el precio y el perfil; el lote equivalente lo dice explícitamente.
      { path: 'rates.energyCostPerKWh', value: charProject.rates.energyCostPerKWh },
      { path: 'specs.loadProfilePreset', value: undefined },
    ];
    reset(charProject);
    const probe = probeStore(store, charProject.id);
    const outcome = store.getState().commitProjectEdits(charProject.id, batch, { source: 'assistant', turnId: 'turn-1', metrics: true });
    assert.ok(outcome.ok, JSON.stringify(!outcome.ok && outcome.errors));
    assert.deepEqual(engine(), AFTER, 'el mismo resultado del motor que fijó F0');
    for (const section of ['client', 'specs', 'rates', 'financials', 'monthlyConsumption'] as const)
      assert.equal(JSON.stringify(active()[section]), JSON.stringify(viaLegacy[section]), `${section} igual que por el camino del asistente`);
    // Una escritura, un sello, una sincronización y un paso de deshacer (el camino antiguo hacía tres de cada).
    assert.deepEqual(probe.writes, [['projects', 'undoHistory', 'canUndo']]);
    assert.deepEqual(probe.syncCalls, [false]);
    assert.equal(probe.updatedAtStamps.length, 1);
    assert.ok(Date.parse(active().updatedAt) > Date.parse(INITIAL_UPDATED_AT));
    const steps = store.getState().undoHistory.journals[charProject.id].undo;
    assert.equal(steps.length, 1);
    assert.equal(steps[0].source, 'assistant');
    assert.equal(steps[0].turnId, 'turn-1');
    assert.ok(steps[0].fields?.some((f) => f.path === 'rates.tariffCode' && !f.derived && f.after === 'BTS1'), 'el paso guarda las rutas de campo');
    assert.ok(steps[0].fields?.some((f) => f.path === 'financials.customITBISSavedUSD' && f.derived), 'también las derivadas (la edición de equipos suelta las cifras manuales del caso auditado)');
    assert.ok(outcome.changes.some((c) => c.path === 'specs.panels[0].count' && c.after === 10));
    assert.ok(outcome.metrics && Math.round(outcome.metrics.after.contractPriceUSD * 100) / 100 === AFTER.contractPriceUSD);
    probe.reset();
    await settleUndoDebounce();
    assert.deepEqual(probe.writes, [], 'nada diferido');
    probe.stop();
    // F2b: sin fijar el precio ni el perfil, el mismo cambio de tarifa por ruta es el gesto del dock: precio de referencia
    // de EDENORTE BTS1 con su fila y el perfil de carga recomendado (aviso de que el precio tecleado se sustituyó).
    reset(charProject);
    const asDock = store.getState().commitProjectEdits(charProject.id, batch.slice(0, -2), { source: 'assistant' });
    assert.ok(asDock.ok);
    assert.equal(active().rates.energyRateSource, 'reference');
    assert.ok(active().rates.billingTariff, 'con la fila de la tarifa nueva');
    assert.ok(active().specs.loadProfilePreset, 'perfil recomendado');
    assert.ok(asDock.warnings.some((w) => /referencia de la tarifa nueva/.test(w)), 'avisa del precio sustituido');
  }
  // ── 4. Deshacer una transacción restaura también las rutas derivadas ───────────────────────────
  {
    const project = baseProject('tx-undo');
    reset(project, DEFAULT_AGENT_POLICY, CATALOG);
    const before = active();
    const outcome = store.getState().commitProjectEdits(project.id, [{ path: 'specs.batteries', value: [battery] }, { path: 'rates.targetCoveragePct', value: 70 }], { source: 'assistant' });
    assert.ok(outcome.ok);
    const derived = outcome.changes.filter((c) => c.derived).map((c) => c.path);
    assert.ok(derived.includes('specs.hasBattery') && derived.includes('specs.panels[0].count'), `derivadas: ${derived.join(', ')}`);
    const entry = store.getState().undoHistory.journals[project.id].undo.at(-1)!;
    assert.deepEqual(entry.fields?.filter((f) => f.derived).map((f) => f.path).sort(), [...derived].sort(), 'el diario guarda las derivadas');
    store.getState().undo();
    const undone = active();
    assert.equal(undone.specs.hasBattery, false, 'deshacer apaga otra vez el almacenamiento');
    assert.equal(readEquipment(undone.specs).panels[0].count, readEquipment(before.specs).panels[0].count, 'y devuelve la cantidad redimensionada');
    assert.equal(undone.rates.targetCoveragePct, before.rates.targetCoveragePct);
    assert.equal(JSON.stringify(undone.specs), JSON.stringify(before.specs));
    store.getState().redo();
    assert.equal(active().specs.hasBattery, true);
  }
  // ── 5. Idempotencia y papelera ──────────────────────────────────────────────────────────────
  {
    const project = baseProject('tx-idem');
    reset(project, DEFAULT_AGENT_POLICY, CATALOG);
    const options = { source: 'assistant' as const, idempotencyKey: 'turn-7:call-2' };
    const first = store.getState().commitProjectEdits(project.id, [{ path: 'rates.targetCoveragePct', value: 70 }], options);
    assert.ok(first.ok && first.written);
    // El usuario cambia la cobertura después; repetir la misma llamada no vuelve a aplicar ni a escribir.
    store.getState().commitProjectEdits(project.id, [{ path: 'rates.targetCoveragePct', value: 85 }], { source: 'dock' });
    const probe = probeStore(store, project.id);
    const again = store.getState().commitProjectEdits(project.id, [{ path: 'rates.targetCoveragePct', value: 70 }], options);
    assert.ok(again.ok && again.duplicate, 'la misma clave devuelve el resultado anterior marcado como repetido');
    assert.equal(active().rates.targetCoveragePct, 85, 'no se reaplica');
    assert.deepEqual(probe.writes, []);
    assert.deepEqual(probe.syncCalls, []);
    const reused = store.getState().commitProjectEdits(project.id, [{ path: 'rates.targetCoveragePct', value: 60 }], options);
    assert.equal(reused.ok, false, 'la misma clave con otro lote es un error, no una aplicación');
    probe.stop();
    // Revisión de F2a2: la huella del lote es la del lote canónico. Un reintento con las ediciones en otro orden, o con un
    // `value: undefined` omitido, es el mismo lote: repetido, no «otro lote».
    const batch: ProjectFieldEdit[] = [{ path: 'specs.saleMarginMultiplier', value: 1.3 }, { path: 'rates.targetCoveragePct', value: 75 }, { path: 'client.quoteDate', value: undefined }];
    const retry = { source: 'assistant' as const, idempotencyKey: 'turn-8:call-1' };
    const original = store.getState().commitProjectEdits(project.id, batch, retry);
    assert.ok(original.ok && original.written, JSON.stringify(!original.ok && original.errors));
    const reordered = store.getState().commitProjectEdits(project.id, [...batch].reverse(), retry);
    assert.ok(reordered.ok && reordered.duplicate, `el mismo lote en otro orden es un reintento: ${JSON.stringify(!reordered.ok && reordered.errors)}`);
    const omitted = store.getState().commitProjectEdits(project.id, [batch[1], { path: 'client.quoteDate' } as ProjectFieldEdit, batch[0]], retry);
    assert.ok(omitted.ok && omitted.duplicate, 'undefined explícito u omitido dan la misma huella');
    const nested = store.getState().commitProjectEdits(project.id, [{ path: 'specs.saleMarginMultiplier', value: 1.31 }, batch[1], batch[2]], retry);
    assert.equal(nested.ok, false, 'un valor distinto sigue siendo otro lote');
    store.getState().moveToTrash(project.id);
    const trashed = store.getState().commitProjectEdits(project.id, [{ path: 'rates.targetCoveragePct', value: 50 }], { source: 'assistant' });
    assert.equal(trashed.ok, false, 'la papelera es de solo lectura');
  }
  // ── 6. El dock escribe por la transacción: 1 escritura, 1 autosync, 1 entrada; mismos valores ─────
  {
    /** Ejecuta `run` con el camino antiguo (porciones del store) y con los escritores del dock, desde el mismo estado. */
    const parity = (label: string, project: ProjectSimulation, run: (writers: ReturnType<typeof createDockWriters>) => void) => {
      reset(project, DEFAULT_AGENT_POLICY, CATALOG);
      const s = store.getState();
      run({ updateClient: s.updateClient, updateSpecs: s.updateSpecs, updateRates: s.updateRates, updateFinancials: s.updateFinancials,
        updateRatesAndSpecs: (rates, specs) => { s.updateRates(rates); if (specs) s.updateSpecs(specs); } });
      const legacy = active();
      reset(project, DEFAULT_AGENT_POLICY, CATALOG);
      run(createDockWriters((edits) => store.getState().commitProjectEdits(project.id, edits, DOCK_COMMIT_OPTIONS)));
      const viaDock = active();
      for (const section of ['client', 'specs', 'rates', 'financials', 'monthlyConsumption', 'customization'] as const)
        assert.equal(canonical(viaDock[section]), canonical(legacy[section]), `${label}: ${section} igual por el dock nuevo`);
    };
    const p = baseProject('tx-dock');
    const ratesCtx = (q: ProjectSimulation) => ({ matrix: undefined, avgMonthlyConsumption: 1000, dopExchangeRate: 60, rates: q.rates, loadProfilePreset: q.specs.loadProfilePreset, canWriteSpecs: true });
    parity('cobertura', p, (w) => w.updateRates({ targetCoveragePct: 80 }));
    parity('distribuidora', p, (w) => { const plan = planDistributorChange(ratesCtx(p), 'EDENORTE'); w.updateRatesAndSpecs(plan.rates, plan.specs); });
    parity('tarifa', p, (w) => { const plan = planTariffChange(ratesCtx(p), 'BTD'); w.updateRatesAndSpecs(plan.rates, plan.specs); });
    parity('provincia', p, (w) => w.updateClient({ province: otherProvince, customMonthlyHSP: undefined }));
    parity('teléfono', p, (w) => w.updateClient({ contactPhone: '809-555-0101' }));
    parity('cantidad de paneles', p, (w) => w.updateSpecs(editEquipmentGroup(p.specs, 'panel', { type: 'update', index: 0, patch: { count: 33 } })));
    parity('modelo del catálogo', p, (w) => w.updateSpecs(buildCatalogSelectionUpdate(p.specs, 'panel', CATALOG[1])));
    parity('añadir batería', p, (w) => w.updateSpecs({ ...editEquipmentGroup(p.specs, 'battery', { type: 'add', item: battery }), hasBattery: true }));
    parity('margen', p, (w) => w.updateSpecs({ saleMarginMultiplier: 1.35 }));
    parity('pérdidas en 0 (el dock confirma por tecla)', p, (w) => w.updateSpecs({ systemLosses: 0 }));
    parity('cobertura vacía (0 = sin dato)', p, (w) => w.updateRates({ targetCoveragePct: 0 }));
    parity('ítem extra', p, (w) => w.updateFinancials({ customItems: [{ id: 'it-1', description: '', quantity: 1, unit: 'UD', unitPriceUSD: 0, exonerateITBIS: true, applyITBIS: true, applyMargin: true }] }));
    parity('fecha «Hoy»', { ...p, client: { ...p.client, quoteDate: '2026-01-15' } }, (w) => w.updateClient({ quoteDate: undefined }));
    reset(p, DEFAULT_AGENT_POLICY, CATALOG);
    const writers = createDockWriters((edits) => store.getState().commitProjectEdits(p.id, edits, DOCK_COMMIT_OPTIONS));
    const probe = probeStore(store, p.id);
    const plan = planDistributorChange(ratesCtx(p), 'EDENORTE');
    writers.updateRatesAndSpecs(plan.rates, plan.specs);
    assert.deepEqual(probe.writes, [['projects', 'undoHistory', 'canUndo']], 'cambiar de distribuidora (tarifas y perfil) es UNA escritura');
    assert.deepEqual(probe.syncCalls, [false], 'y una sincronización diferida, como antes');
    // Una ráfaga del dock sigue siendo un paso de Ctrl+Z.
    writers.updateRates({ targetCoveragePct: 81 });
    writers.updateRates({ targetCoveragePct: 82 });
    const journal = store.getState().undoHistory.journals[p.id];
    assert.equal(journal.undo.length, 1, 'la ráfaga se agrupa en un paso');
    assert.equal(journal.undo[0].source, 'dock');
    assert.ok(journal.undo[0].fields?.some((f) => f.path === 'rates.targetCoveragePct' && f.after === 82));
    assert.ok(journal.undo[0].fields?.some((f) => f.path === 'rates.distributor'));
    // Una edición sin efecto no escribe ni sincroniza.
    probe.reset();
    writers.updateRates({ targetCoveragePct: 82 });
    assert.deepEqual(probe.writes, []);
    assert.deepEqual(probe.syncCalls, []);
    probe.stop();
    store.getState().undo();
    assert.equal(active().rates.distributor, p.rates.distributor, 'deshacer revierte la ráfaga completa');
    // editsFromPatch: un parche de sección es una lista de ediciones por ruta, sin perder las claves que valen undefined.
    assert.deepEqual(editsFromPatch('client', { province: 'X', customMonthlyHSP: undefined }), [{ path: 'client.province', value: 'X' }, { path: 'client.customMonthlyHSP', value: undefined }]);
  }
  // ── 7. Hallazgos de la revisión de F2a2 ─────────────────────────────────────────────────────
  {
    // (a) Las dependencias que se rechazan se comprueban contra el estado ya normalizado: pasar a aislado y elegir el
    // generador y su costo en UN lote estricto es válido en cualquier orden (antes, el lote se leía sin derivar
    // `isZeroExport` y «Conexión a la red» seguía resolviéndose como conectada).
    const base = baseProject('tx-offgrid');
    const offGrid: ProjectFieldEdit[] = [
      { path: 'rates.gridConnection', value: 'off_grid' },
      { path: 'rates.supplyAlternative', value: 'generator' },
      { path: 'rates.generatorCostPerKWh', value: 0.35 },
    ];
    let expected: string | undefined;
    for (const order of permutations(offGrid)) {
      const result = applyProjectEdits(base, order, ctx);
      assert.ok(result.ok, `aislado + generador + costo en un lote: ${JSON.stringify(!result.ok && result.errors)}`);
      assert.equal(result.project.rates.gridConnection, 'off_grid');
      assert.equal(result.project.rates.isZeroExport, true);
      assert.equal(result.project.rates.supplyAlternative, 'generator');
      assert.equal(result.project.rates.generatorCostPerKWh, 0.35);
      expected ??= sectionsJson(result.project);
      assert.equal(sectionsJson(result.project), expected, 'en cualquier orden');
    }
    // Sin aislado, el generador sigue rechazándose; el mensaje dice qué hacer según lo que trae el lote.
    const missing = applyProjectEdits(base, [{ path: 'rates.supplyAlternative', value: 'generator' }], ctx);
    assert.ok(!missing.ok && /inclúyelo en el mismo lote/.test(missing.errors[0].message), JSON.stringify(!missing.ok && missing.errors));
    const contradicted = applyProjectEdits(base, [{ path: 'rates.supplyAlternative', value: 'generator' }, { path: 'rates.gridConnection', value: 'zero_export' }], ctx);
    assert.ok(!contradicted.ok && /el lote lo deja en/.test(contradicted.errors[0].message) && !/mismo lote/.test(contradicted.errors[0].message), JSON.stringify(!contradicted.ok && contradicted.errors));
    // (b) Añadir o quitar un grupo: el diff informa el elemento con la etiqueta de su lista, no con la ruta cruda.
    const panel0 = readEquipment(base.specs).panels[0];
    const added = ok(applyProjectEdits(base, [{ path: 'specs.panels', value: [panel0, { ...panel0, id: 'pan-2', count: 4 }] }], ctx));
    const addedGroup = added.changes.find((c) => c.path === 'specs.panels[1]');
    assert.equal(addedGroup?.label, 'Paneles (#2)', JSON.stringify(added.changes.map((c) => [c.path, c.label])));
    const removed = ok(applyProjectEdits(added.project, [{ path: 'specs.panels', value: [readEquipment(added.project.specs).panels[0]] }], ctx));
    assert.equal(removed.changes.find((c) => c.path === 'specs.panels[1]')?.label, 'Paneles (#2)');
    const extra = ok(applyProjectEdits(base, [{ path: 'financials.customItems', value: [{ id: 'it-9', description: 'Estructura', quantity: 1, unitPriceUSD: 50, exonerateITBIS: false }] }], ctx));
    for (const c of [...added.changes, ...removed.changes, ...extra.changes]) assert.notEqual(c.label, c.path, `${c.path} tiene etiqueta en español`);
    // (c) Borrar un dato opcional no activa su dependencia: vaciar las coordenadas no pasa a GPS; borrar el costo o la
    // profundidad de descarga de una batería no enciende «Incluir batería».
    const cleared = ok(applyProjectEdits(base, [{ path: 'client.coordinates', value: '' }], ctx));
    assert.equal(cleared.project.client.solarSourceMode, base.client.solarSourceMode, 'vaciar las coordenadas no cambia la fuente de radiación');
    assert.deepEqual(cleared.derivedEdits, []);
    const undefinedCoords = ok(applyProjectEdits(base, [{ path: 'client.coordinates', value: undefined }], ctx));
    assert.deepEqual(undefinedCoords.derivedEdits, []);
    const gps = ok(applyProjectEdits(base, [{ path: 'client.coordinates', value: '18.5, -69.9' }], ctx));
    assert.equal(gps.project.client.solarSourceMode, 'gps', 'unas coordenadas escritas sí activan GPS');
    const storedBattery = { ...base, specs: { ...base.specs, ...editEquipmentGroup(base.specs, 'battery', { type: 'add', item: battery }), hasBattery: false } };
    const offBattery = ok(applyProjectEdits(storedBattery, [{ path: 'specs.batteries[0].unitPriceUSD', value: undefined }, { path: 'specs.batteries[0].dodPct', value: undefined }], ctx));
    assert.equal(offBattery.project.specs.hasBattery, false, 'borrar un dato opcional de la batería no la incluye');
    assert.deepEqual(offBattery.derivedEdits, []);
    const priced = ok(applyProjectEdits(storedBattery, [{ path: 'specs.batteries[0].unitPriceUSD', value: 1800 }], ctx));
    assert.equal(priced.project.specs.hasBattery, true, 'darle precio a la batería sí la incluye');
    // (d) Un lote que no es una lista es un error que dice qué esperaba, no un lote vacío.
    for (const bad of [{}, null, 'specs.count', { path: 'rates.targetCoveragePct', value: 80 }]) {
      const result = applyProjectEdits(base, bad as never, ctx);
      assert.ok(!result.ok && /lista de \{path, value\}/.test(result.errors[0].message), `${JSON.stringify(bad)}: ${JSON.stringify(result)}`.slice(0, 200));
    }
    // (e) El diff no serializa la personalización entera cuando cambia el cliente (puede llevar logos en base64 y el dock
    // confirma por tecla): compara clave por clave y lo que no cambió se descarta por referencia.
    let serialized = 0;
    const heavy = { toJSON: () => { serialized++; return 'logo'; } };
    const withLogo = { ...base, customization: { ...(base.customization ?? {}), companyLogo: heavy } } as unknown as ProjectSimulation;
    const named = ok(applyProjectEdits(withLogo, [{ path: 'client.name', value: 'Cliente nuevo' }], ctx));
    assert.equal(serialized, 0, 'la personalización sin cambios no se serializa');
    assert.deepEqual(named.changes.map((c) => c.path), ['client.name']);
    const phoned = ok(applyProjectEdits(withLogo, [{ path: 'client.contactPhone', value: '809-555-0142' }], ctx));
    assert.equal(serialized, 0);
    assert.deepEqual(phoned.changes.map((c) => [c.path, c.derived]).sort(), [['client.contactPhone', false], ['customization.clientPhone', true]]);
  }
  // ── Ahorro anual en kWh: la misma suma que el Simulador y el PDF ─────────────────────────────────────────────────────
  {
    const simulatorSum = (project: ProjectSimulation, mode: 'legacy' | 'self_consumption') => Math.round(calculateProjectFinancialSummary(project, mode).monthlyBreakdown
      .reduce((sum, m) => sum + (m.effectiveSavedKWh || (m.solarSelfConsumedKWh + (m.netExportCreditKWh || 0))), 0) * 10) / 10;
    const withRates = (rates: Partial<ProjectSimulation['rates']>): ProjectSimulation => {
      const p = baseProject('tx-savings');
      p.rates = { ...p.rates, ...rates };
      return p;
    };
    const netMetering = withRates({ gridConnection: 'grid_export', isZeroExport: false });
    const zeroExport = withRates({ gridConnection: 'zero_export', isZeroExport: true });
    const generator = withRates({ gridConnection: 'off_grid', isZeroExport: true, supplyAlternative: 'generator', generatorCostPerKWh: 0.35 });
    for (const mode of ['legacy', 'self_consumption'] as const) for (const project of [netMetering, zeroExport, generator]) {
      const metrics = projectEditMetrics(project, mode);
      assert.equal(metrics.annualSavingsKWh, simulatorSum(project, mode), `${mode} ${project.rates.gridConnection}`);
      assert.ok(metrics.annualSavingsKWh! > 0);
    }
    // Sin comparación de ahorro (aislado) o generador sin costo: sin la cifra (ni un cero).
    for (const rates of [{ supplyAlternative: 'no_comparison' }, { supplyAlternative: 'generator', generatorCostPerKWh: undefined }] as const) {
      const project = withRates({ gridConnection: 'off_grid', isZeroExport: true, ...rates });
      assert.equal('annualSavingsKWh' in projectEditMetrics(project), false, JSON.stringify(rates));
    }
  }
});

// F3c: `propose_project_update` como fachada. Sigue funcionando una versión más para los agentes externos, con la MISMA
// definición (contrato congelado, testFrozenAgentContract) y el mismo resultado observable; por dentro, al aplicar, delega en la
// transacción nueva (`commitProjectEdits`: una escritura, un sello, un autosync) SOLO cuando la transacción deja exactamente la
// misma propuesta que el camino antiguo (los parches por sección en orden: cliente, specs, tarifas, finanzas, consumos). Si
// las reglas nuevas cambiarían algo (p. ej. una tarifa trae su precio de referencia y su perfil, que el camino antiguo
// conservaba), si la transacción rechaza el lote o si no habría cambios, se queda en el camino antiguo, que fijó F0
// (testAssistantEditCharacterization sigue igual).
await section('ProposeProjectUpdateFacade', async () => {
  const store = useSimulationStore;
  const INITIAL_UPDATED_AT = '2026-01-01T00:00:00.000Z';
  const project = { ...structuredClone(BENCHMARK_PROJECT), id: 'facade', syncStatus: 'local_only' as const, updatedAt: INITIAL_UPDATED_AT, createdAt: INITIAL_UPDATED_AT };
  const catalog = structuredClone(DEFAULT_EQUIPMENT_CATALOG);
  const open = (policy = DEFAULT_AGENT_POLICY) => {
    store.setState({
      appAssistantEnabled: true, workspaceScope: 'local', projects: [structuredClone(project)], activeProjectId: project.id, activeView: 'simulator',
      equipmentCatalog: structuredClone(catalog), deletedEquipmentIds: [], equipmentConflicts: {}, sessionGeneration: 0,
      agentPolicy: policy, agentActivity: [], pendingAgentActions: [], undoHistory: EMPTY_UNDO_HISTORY, canUndo: false, canRedo: false,
      syncSettings: { ...store.getState().syncSettings, currentUser: null, authToken: null, autoSyncEnabled: false },
    });
    store.getState().setActiveProject(project.id, 'simulator');
  };
  const active = () => store.getState().getActiveProject();
  const external = () => ({ source: 'mcp' as const, owner: assistantOwner(), clientLabel: 'Claude Code' });
  const call = (title: string, edits: { section: string; field: string; valueJson: string }[]) => ({ name: 'propose_project_update', args: { id: project.id, title, edits } });
  const SECTIONS = ['client', 'specs', 'rates', 'financials', 'monthlyConsumption', 'consumptionEstimate', 'customization'] as const;
  const sections = (p: ProjectSimulation) => JSON.stringify(SECTIONS.map((s) => p[s]));
  /** El camino antiguo, calculado a mano y sin la fachada: un `applyProjectEdit` por sección, en el orden de `applyAssistantAction`. */
  const legacyByHand = (before: ProjectSimulation, patches: { client?: object; rates?: object; financials?: object }) => {
    const ctx = { equipmentCatalog: store.getState().equipmentCatalog, tariffMatrix: store.getState().tariffMatrix };
    let next = before;
    if (patches.client) next = { ...next, ...applyProjectEdit(next, { kind: 'client', patch: patches.client }, ctx) };
    if (patches.rates) next = { ...next, ...applyProjectEdit(next, { kind: 'rates', patch: patches.rates as never }, ctx) };
    if (patches.financials) next = { ...next, ...applyProjectEdit(next, { kind: 'financials', patch: patches.financials as never }, ctx) };
    return next;
  };
  // ── 1. Equivalente: cliente + cobertura + tasa de descuento (tres secciones, sin precios) ─────────────────────────────────
  const threeSections = [
    { section: 'client', field: 'contactPhone', valueJson: '"809-555-0101"' },
    { section: 'rates', field: 'targetCoveragePct', valueJson: '80' },
    { section: 'financials', field: 'discountRatePct', valueJson: '9' },
  ];
  open();
  const expected = legacyByHand(active(), { client: { contactPhone: '809-555-0101' }, rates: { targetCoveragePct: 80 }, financials: { discountRatePct: 9 } });
  assert.notEqual(sections(expected), sections(active()), 'el lote sí cambia la propuesta');
  let probe = probeStore(store, project.id);
  const outcome = await executeAgentTool(call('Contacto, cobertura y descuento', threeSections), external());
  assert.equal(outcome.status, 'applied', JSON.stringify(outcome));
  // El resultado que ve el agente externo no cambia de forma: el mismo {status, edits} de siempre.
  assert.deepEqual(Object.keys(outcome.status === 'applied' ? outcome.data as object : {}), ['status', 'edits']);
  assert.deepEqual((outcome as { data: { edits: unknown[] } }).data.edits, [
    { section: 'client', field: 'contactPhone', value: '809-555-0101' },
    { section: 'rates', field: 'targetCoveragePct', value: 80 },
    { section: 'financials', field: 'discountRatePct', value: 9 },
  ]);
  // La propuesta queda EXACTAMENTE como por el camino antiguo…
  assert.equal(sections(active()), sections(expected), 'misma propuesta que con un parche por sección');
  // …pero en una escritura, un sello y un autosync (el camino antiguo hacía tres de cada).
  assert.deepEqual(probe.writes, [['projects', 'undoHistory', 'canUndo'], ['agentActivity']], 'una escritura a projects y el registro');
  assert.deepEqual(probe.syncCalls, [false]);
  assert.equal(probe.updatedAtStamps.length, 1);
  assert.ok(Date.parse(active().updatedAt) > Date.parse(INITIAL_UPDATED_AT));
  assert.equal(active().syncStatus, 'local_only');
  // Ctrl+Z: un paso, con la misma fuente y las mismas secciones que el camino antiguo, y además las rutas de campo.
  const steps = store.getState().undoHistory.journals[project.id].undo;
  assert.equal(steps.length, 1);
  assert.equal(steps[0].source, 'user', 'la misma fuente que dejaba el camino antiguo');
  // (el teléfono del cliente es espejo del documento: las reglas también tocan `customization`, igual que en el camino antiguo)
  assert.deepEqual(steps[0].paths.map((p) => p.path).sort(), ['client', 'customization', 'financials', 'rates']);
  assert.ok(steps[0].fields?.some((f) => f.path === 'rates.targetCoveragePct' && f.after === 80 && !f.derived));
  // La actividad del agente se deshace como siempre (restaura las secciones de antes).
  const entry = store.getState().agentActivity[0];
  assert.equal(entry.tool, 'propose_project_update');
  assert.equal(entry.source, 'mcp');
  assert.deepEqual(entry.undo?.fields, [...SECTIONS]);
  probe.reset();
  await settleUndoDebounce();
  assert.deepEqual(probe.writes, [], 'nada diferido');
  probe.stop();
  assert.equal(store.getState().undoAgentActivity(entry.id).success, true);
  assert.equal(sections(active()), sections(project), 'deshacer devuelve la propuesta original');
  // ── 2. No equivalente: la tarifa por ruta trae su precio y su perfil; el camino antiguo los conservaba → no delega ──────────
  const tariff = [
    { section: 'client', field: 'distributor', valueJson: '"EDENORTE"' },
    { section: 'client', field: 'tariffCode', valueJson: '"BTS1"' },
    { section: 'rates', field: 'distributor', valueJson: '"EDENORTE"' },
    { section: 'rates', field: 'tariffCode', valueJson: '"BTS1"' },
  ];
  open();
  const tariffExpected = legacyByHand(active(), { client: { distributor: 'EDENORTE', tariffCode: 'BTS1' }, rates: { distributor: 'EDENORTE', tariffCode: 'BTS1' } });
  probe = probeStore(store, project.id);
  assert.equal((await executeAgentTool(call('Tarifa', tariff), external())).status, 'applied');
  assert.deepEqual(probe.writes, [['projects', 'undoHistory', 'canUndo'], ['projects', 'undoHistory'], ['agentActivity']], 'camino antiguo: una escritura por sección, como fija F0');
  assert.equal(sections(active()), sections(tariffExpected));
  assert.equal(active().rates.energyCostPerKWh, project.rates.energyCostPerKWh, 'conserva el precio de energía, como siempre');
  probe.stop();
  // ── 3. Sin cambios: el camino antiguo ya no escribe ni estampa (el contenido es igual: `historyContentEqual`) ─────────────────────────────────
  open();
  probe = probeStore(store, project.id);
  assert.equal((await executeAgentTool(call('Igual', [{ section: 'rates', field: 'targetCoveragePct', valueJson: String(project.rates.targetCoveragePct) }]), external())).status, 'applied');
  assert.deepEqual(probe.writes.filter((w) => w.includes('projects')).length, 0, 'sin cambios de contenido no se escribe la propuesta');
  assert.equal(probe.updatedAtStamps.length, 0, 'ni se sella updatedAt');
  probe.stop();
  // ── 4. La decisión, pura ──────────────────────────────────────────────────────────────────────────────────────────────────
  open();
  const ctx = { equipmentCatalog: store.getState().equipmentCatalog, tariffMatrix: store.getState().tariffMatrix };
  const patchesOf = (edits: { section: string; field: string; value: unknown }[]) => legacySectionPatches(edits as never, store.getState().equipmentCatalog);
  const same = planFacadeCommit(active(), patchesOf([{ section: 'rates', field: 'targetCoveragePct', value: 80 }, { section: 'client', field: 'contactPhone', value: '1' }]), ctx);
  assert.equal(same.delegate, true);
  assert.deepEqual(same.delegate && same.edits.map((e) => e.path).sort(), ['client.contactPhone', 'rates.targetCoveragePct']);
  const differs = planFacadeCommit(active(), patchesOf([{ section: 'rates', field: 'tariffCode', value: 'BTS1' }]), ctx);
  assert.deepEqual(differs, { delegate: false, reason: 'rules_differ' });
  const nothing = planFacadeCommit(active(), patchesOf([{ section: 'rates', field: 'targetCoveragePct', value: project.rates.targetCoveragePct }]), ctx);
  assert.deepEqual(nothing, { delegate: false, reason: 'no_changes' });
  // Un campo que el registro no conoce (el camino antiguo lo admite): la transacción lo rechaza → camino antiguo.
  const unknownField = planFacadeCommit(active(), { specs: { campoInventado: 1 } }, ctx);
  assert.deepEqual(unknownField, { delegate: false, reason: 'rejected' });
  // El camino antiguo puro coincide con el de las porciones del store.
  assert.equal(sections(legacyPatchesResult(active(), { client: { contactPhone: '809-555-0101' }, rates: { targetCoveragePct: 80 }, financials: { discountRatePct: 9 } }, ctx)), sections(expected));
  // Los parches por sección: los grupos del catálogo como los arma la herramienta (precio manual, sin autodimensionado).
  const panel = catalog.find((e) => e.type === 'panel')!;
  const groupPatches = patchesOf([{ section: 'specs', field: 'panels', value: [{ id: panel.id, count: 3, unitPriceUSD: 90 }] }]);
  assert.equal(groupPatches.specs?.autoCalculatePanels, false);
  assert.deepEqual((groupPatches.specs?.panels as { id: string; priceSource: string; brandModel: string }[])[0], {
    id: panel.id, count: 3, unitPriceUSD: 90, priceSource: 'manual', brandModel: panel.displayName, weightKilos: panel.weightKg,
    powerW: panel.powerW, efficiencyPct: panel.efficiencyPct, tempCoeff: panel.tempCoeff, annualDegradation: panel.annualDegradation,
  });
});

// F2a2: registro de campos editables de una propuesta (`src/domain/projectFields.ts`). Recorre el registro: cada ruta se
// lee y se escribe en un proyecto de ejemplo y respeta su rango; cada control del dock tiene entrada (o motivo para no
// tenerla); y todo lo que escriben los constructores de parche del dock son rutas registradas y escribibles.
await section('ProjectFieldRegistry', async () => {
  const catalog = structuredClone(DEFAULT_EQUIPMENT_CATALOG);
  const ctx = { equipmentCatalog: catalog };
  const battery = { id: 'bat-1', brandModel: 'Batería X', capacityKWh: 10, count: 1, unitPriceUSD: 2000, dodPct: 90, efficiencyPct: 95 };
  /** Propuesta de ejemplo: caso de referencia con baterías, ítems y descuentos, para que toda ruta exista. */
  function sampleProject(): ProjectSimulation {
    const p = structuredClone(BENCHMARK_PROJECT);
    p.id = 'registry-sample';
    p.specs = { ...p.specs, hasBattery: true, ...editEquipmentGroup(p.specs, 'battery', { type: 'update', index: 0, patch: battery }) };
    p.financials = {
      ...p.financials,
      customItems: [{ id: 'it-1', description: 'Estructura', quantity: 2, unit: 'UD', unitPriceUSD: 50, exonerateITBIS: true, applyMargin: true }],
      customDiscounts: [{ id: 'd-1', description: 'Cierre', type: 'fixed', value: 100, target: 'general' }],
    };
    return p;
  }
  /**
   * Proyecto que cumple las dependencias que se rechazan (régimen, aislado…) de una definición. Todas en UN lote estricto
   * (revisión de F2a2): fijarlas de una en una ocultaba que la validación leía el lote sin normalizar la conexión.
   */
  function projectFor(def: ProjectFieldDefinition): ProjectSimulation {
    const p = sampleProject();
    if (!def.requires?.length) return p;
    const result = applyProjectEdits(p, def.requires.map((requirement) => ({ path: requirement.path, value: requirement.value })), ctx);
    assert.ok(result.ok, `${def.path}: sus dependencias se pueden fijar en un solo lote: ${!result.ok && JSON.stringify(result.errors)}`);
    return result.project;
  }
  /** Un valor válido distinto del actual, deducido del tipo y del rango (o el `sample` de la definición). */
  function validValue(def: ProjectFieldDefinition, current: unknown): unknown {
    if ('sample' in def) return def.sample;
    switch (def.type) {
      case 'boolean': return !current;
      case 'enum': return def.values!.find((value) => value !== current) ?? def.values![0];
      case 'string': return `Valor de prueba ${def.path}`.slice(0, def.maxLength ?? 200);
      case 'date': return '2026-02-03';
      case 'number': {
        const min = def.min ?? 0;
        const max = def.max ?? min + 1000;
        const mid = def.integer ? Math.round((min + max) / 2) : Math.round(((min + max) / 2) * 100) / 100;
        return mid === current ? (def.integer ? mid + 1 : mid + 0.01) : mid;
      }
      case 'numberList': return Array.from({ length: def.length ?? 12 }, (_, i) => Math.min(def.max ?? 1000, (def.min ?? 0) + 1 + i));
      default: throw new Error(`${def.path}: tipo ${def.type} sin valor de prueba; añade \`sample\``);
    }
  }
  // ── 1. Forma del registro ──────────────────────────────────────────────────────────────────
  const paths = PROJECT_FIELDS.map((def) => def.path);
  assert.equal(new Set(paths).size, paths.length, 'cada ruta aparece una vez');
  for (const def of PROJECT_FIELDS) {
    assert.ok(def.label.trim().length > 2, `${def.path}: etiqueta en español`);
    assert.ok(/^(client|specs|rates|financials|monthlyConsumption|customization|aiSource)\b/.test(def.path), `${def.path}: ruta bajo una sección del proyecto`);
    assert.ok(['client', 'rates', 'equipment', 'costs', 'financials', 'energy', 'document'].includes(def.section), `${def.path}: sección conocida`);
    for (const requirement of def.requires ?? []) assert.ok(findProjectField(requirement.path), `${def.path}: depende de una ruta registrada (${requirement.path})`);
    if (def.origin === 'control') assert.ok(def.anchor || def.anchorNote, `${def.path}: un control del dock lleva su ancla o el motivo de no tenerla`);
    assert.equal(findProjectField(concretePath(def.path)), def, `${def.path}: la ruta concreta encuentra su definición`);
  }
  assert.ok(PROJECT_FIELDS.filter((def) => def.origin === 'control').length >= 50, 'el registro cubre los controles del simulador');
  for (const entry of UNREGISTERED_SIMULATOR_CONTROLS) assert.ok(entry.control && entry.reason.length > 10, 'lo que queda fuera lleva su motivo');
  // ── 2. Cada ruta se lee y se escribe, y respeta su rango ─────────────────────────────────────
  for (const def of PROJECT_FIELDS) {
    const project = projectFor(def);
    const concrete = concretePath(def.path);
    const current = readProjectField(project, concrete);
    if (def.readOnly) {
      const result = applyProjectEdits(project, [{ path: concrete, value: current }], ctx);
      assert.equal(result.ok, false, `${def.path}: solo lectura por ruta`);
      continue;
    }
    if (def.type === 'list' || def.type === 'object') {
      // Listas y objetos: reescribir el valor actual se acepta y no cambia nada.
      const result = applyProjectEdits(project, [{ path: concrete, value: current }], ctx);
      assert.ok(result.ok, `${def.path}: reescribir su valor actual es válido (${JSON.stringify(!result.ok && result.errors)})`);
      continue;
    }
    const value = validValue(def, current);
    const result = applyProjectEdits(project, [{ path: concrete, value }], ctx);
    assert.ok(result.ok, `${def.path}: ${JSON.stringify(value)} es válido (${JSON.stringify(!result.ok && result.errors)})`);
    assert.deepEqual(readProjectField(result.project, concrete), value, `${def.path}: se lee lo que se escribió`);
    const rejects = (bad: unknown, why: string) => {
      const rejected = applyProjectEdits(project, [{ path: concrete, value: bad }], ctx);
      assert.equal(rejected.ok, false, `${def.path}: rechaza ${why}`);
      if (!rejected.ok) assert.ok(rejected.errors[0].message.includes(def.label), `${def.path}: el mensaje nombra el campo`);
    };
    if (def.type === 'number') {
      rejects('7', 'un texto');
      rejects(Number.NaN, 'un número no finito');
      if (def.min !== undefined) rejects(def.min - 1, 'un valor bajo el mínimo');
      if (def.max !== undefined) rejects(def.max + 1, 'un valor sobre el máximo');
      if (def.integer) rejects((def.min ?? 0) + 1.5, 'un no entero');
    }
    if (def.type === 'enum') rejects('valor-inventado', 'un valor fuera de la lista');
    if (def.type === 'boolean') rejects('sí', 'un texto');
    if (def.type === 'string' && def.maxLength) rejects('x'.repeat(def.maxLength + 1), 'un texto demasiado largo');
    if (def.type === 'numberList') rejects([1, 2, 3], 'una lista de otro largo');
    if (!def.optional && def.type !== 'string') rejects(undefined, 'quedar vacío');
  }
  // ── 3. Cada control del dock está en el registro (o tiene motivo para no estar) ──────────────
  const root = process.cwd();
  function walk(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) walk(full, out);
      else if (/\.tsx$/.test(name)) out.push(full);
    }
    return out;
  }
  const dockSources = [...walk(path.join(root, 'src/components/simulator/sidebar')), ...walk(path.join(root, 'src/components/simulator/params/sections'))];
  const found = new Set<string>();
  for (const file of dockSources) {
    const source = readFileSync(file, 'utf8');
    for (const match of source.matchAll(/\b(?:id|htmlFor|labelId)=["']((?:pd|dock)-[a-z0-9-]+)["']/g)) found.add(match[1]);
    for (const match of source.matchAll(/\bid=\{`(pd-cost)-\$\{kind\}-\$\{index\}`\}/g)) for (const kind of ['panel', 'inverter', 'battery']) found.add(`${match[1]}-${kind}-{i}`);
  }
  const anchors = new Map(PROJECT_FIELDS.filter((def) => def.anchor).map((def) => [def.anchor!, def.path]));
  const missing = [...found].filter((anchor) => !anchors.has(anchor) && !(anchor in DOCK_NON_FIELD_ANCHORS));
  assert.deepEqual(missing, [], `controles del dock sin entrada en el registro (añádelos o explica por qué no son un campo):\n${missing.join('\n')}`);
  // Las secciones del dock (`dock-${key}`, ParameterDockPanel) son el ancla de los campos sin control propio con id.
  const SECTION_ANCHORS = ['dock-client', 'dock-rates', 'dock-equipment', 'dock-costs', 'dock-financials'];
  assert.ok(readFileSync(path.join(root, 'src/components/simulator/sidebar/ParameterDockPanel.tsx'), 'utf8').includes('id={`dock-${key}`}'), 'las secciones del dock siguen con id dock-<sección>');
  const stale = [...anchors.keys()].filter((anchor) => !found.has(anchor) && !SECTION_ANCHORS.includes(anchor));
  assert.deepEqual(stale, [], `anclas del registro que ya no existen en el dock:\n${stale.join('\n')}`);
  for (const anchor of Object.keys(DOCK_NON_FIELD_ANCHORS)) assert.ok(found.has(anchor), `${anchor} ya no existe en el dock: quítalo de DOCK_NON_FIELD_ANCHORS`);
  // ── 4. Todo lo que escriben los constructores de parche del dock es una ruta registrada y escribible ──
  const p = sampleProject();
  const rates = { matrix: undefined, avgMonthlyConsumption: 1000, dopExchangeRate: 60, rates: p.rates, loadProfilePreset: p.specs.loadProfilePreset, canWriteSpecs: true };
  const specsPatches: Array<[string, Partial<SystemSpecs>]> = [
    ['perfil comercial', loadProfileChange('commercial')],
    ['perfil manual', loadProfileChange('custom')],
    ['consumo diurno', daytimeSliderChange(60)],
    ['perfil por distribuidora', planDistributorChange(rates, 'EDENORTE').specs!],
    ['mejor proveedor', bestSupplierPricingPatch(p.specs, { panel: catalog.find((e) => e.type === 'panel'), inverter: catalog.find((e) => e.type === 'inverter'), battery: catalog.find((e) => e.type === 'battery') })],
    ['precio a mano', manualUnitPricePatch(p.specs, 'panel', 0, 99)],
    ['$/W', { pricingMode: 'direct_watt', ...wattPricePatch(1.2) }],
    ['$/kWp', { pricingMode: 'direct_watt', ...kwpPricePatch(1200) }],
    ['margen', { saleMarginMultiplier: multiplierFromMarginInput(30) }],
    ['modelo de panel', buildCatalogSelectionUpdate(p.specs, 'panel', catalog.find((e) => e.type === 'panel')!)],
    ['modelo de batería', buildCatalogSelectionUpdate(p.specs, 'battery', catalog.find((e) => e.type === 'battery')!)],
  ];
  const collected: Partial<SystemSpecs>[] = [];
  for (const kind of ['panel', 'inverter', 'battery'] as const) {
    const actions = createGroupActions(kind, p.specs, catalog, (patch) => collected.push(patch));
    actions.add();
    actions.setCount(0, 4);
    actions.setBrand(0, 'Marca escrita a mano');
    actions.setMagnitude(0, 5);
    actions.select(0, catalog.find((e) => e.type === kind)!);
  }
  collected.forEach((patch, i) => specsPatches.push([`grupo de equipos ${i}`, patch]));
  const ratesPatches = [
    ['distribuidora', planDistributorChange(rates, 'EDENORTE').rates],
    ['tarifa', planTariffChange(rates, 'BTD').rates],
    ['tarifa oficial', planApplyReference(rates)],
    ['aislado', gridConnectionFields('off_grid')],
    ['SIE-007', sie007UpgradePatch({ ...p.rates, netMeteringRegime: 'legacy_retention', gridUseChargeDOPPerKWh: undefined })],
    ...settlementPriceOptions(0).map((option) => ['liquidación', option.patch] as const),
    ...fixedChargeTierBasisOptions().map((option) => ['rango del cargo fijo', option.patch] as const),
  ] as const;
  const item = newCustomItem();
  const discount = newCustomDiscount();
  const financialPatches = [
    ['ítem nuevo', { customItems: [item] }],
    ['ITBIS del ítem', { customItems: patchById([item], item.id, itbisPatch(false)) }],
    ['descuento nuevo', { customDiscounts: [discount] }],
  ] as const;
  const all: Array<[string, ProjectFieldEdit[]]> = [
    ...specsPatches.map(([label, patch]) => [label, editsFromPatch('specs', patch)] as [string, ProjectFieldEdit[]]),
    ...ratesPatches.map(([label, patch]) => [label, editsFromPatch('rates', patch)] as [string, ProjectFieldEdit[]]),
    ...financialPatches.map(([label, patch]) => [label, editsFromPatch('financials', patch)] as [string, ProjectFieldEdit[]]),
  ];
  for (const [label, edits] of all) {
    for (const edit of edits) {
      const def = findProjectField(edit.path);
      assert.ok(def && !def.readOnly, `${label}: ${edit.path} es una ruta registrada y escribible`);
    }
    const result = applyProjectEdits(p, edits, ctx, { validation: 'dock' });
    assert.ok(result.ok, `${label}: el dock puede escribir su parche por la transacción (${JSON.stringify(!result.ok && result.errors)})`);
  }
  console.log(`PASS: registro de campos (${PROJECT_FIELDS.length} rutas; ${PROJECT_FIELDS.filter((d) => d.origin === 'control').length} controles; ${UNREGISTERED_SIMULATOR_CONTROLS.length} controles fuera con motivo).`);
});

done();
