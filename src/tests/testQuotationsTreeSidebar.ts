// Dock lateral de Cotizaciones (docs/QUOTATIONS.md#catálogo): adaptación del dock de Inicio con la misma marca, árbol,
// carpetas y pie de cuenta. «Cotizaciones» (vista general), «Equipo» (filtro por autor) y «Carpetas» (filtro, lista y
// destino de arrastre); sin papelera. El arrastre usa su propio tipo MIME y nunca `text/plain` (ids de propuestas).
import './support/cssStub';
import './support/assetStub';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { emptyQuotationContent } from '../../shared/quotations';
import type { QuotationRecord } from '../types/quotation';
import type { ProjectFolder } from '../types/folder';
import { useSimulationStore } from '../store/useSimulationStore';
import { QUOTATION_DRAG_MIME, hasQuotationDrag, readQuotationDrag, writeQuotationDrag } from '../components/quotations/hub/quotationDrag';

// Import dinámico: la marca del dock es un `.png`, que `assetStub` resuelve una vez registrado.
const { QuotationsTreeSidebar } = await import('../components/quotations/hub/QuotationsTreeSidebar');
const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8');

const TODAY = '2026-12-01';
let sequence = 0;
const quotation = (patch: Partial<QuotationRecord> = {}): QuotationRecord => {
  sequence++;
  return {
    ...emptyQuotationContent(TODAY),
    id: `q-${sequence}`,
    number: `COT-2026-${String(sequence).padStart(4, '0')}`,
    version: 1, baseVersion: 1, createdById: 'u-1', createdBy: 'Ana Pérez',
    createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z',
    client: { name: `Cliente ${sequence}`, attention: '', taxId: '', phone: '', email: '', address: '' },
    ...patch,
  };
};
const general = quotation({ client: { name: 'Residencial Vista Sol', attention: '', taxId: '', phone: '', email: '', address: '' } });
const unnumbered = quotation({ number: null, client: { name: '', attention: '', taxId: '', phone: '', email: '', address: '' }, createdBy: 'Luis' });
const vip = quotation({ folderId: 'f-vip', createdBy: 'luis' });
const hiddenOne = quotation({ folderId: 'f-hidden' });
const quotations = [general, unnumbered, vip, hiddenOne];
const folders: ProjectFolder[] = [
  { id: 'f-vip', name: 'Clientes VIP', color: '#3b82f6', createdAt: '2026-11-01T00:00:00.000Z' },
  { id: 'f-hidden', name: 'Archivo', hideFromGeneral: true, visibility: 'private', createdAt: '2026-11-02T00:00:00.000Z' },
  { id: 'f-empty', name: 'Sin uso', createdAt: '2026-11-03T00:00:00.000Z' },
];
const noop = () => undefined;
const props = {
  quotations, folders, hiddenFolderIds: new Set(['f-hidden']), folderId: null as string | null, author: null as string | null, selectedId: null as string | null,
  readOnly: false, onShowAll: noop, onFolder: noop, onAuthor: noop, onSelect: noop, onOpen: noop, onMove: noop,
};

const initial = { ...useSimulationStore.getState() };
const syncServerSnapshot = () => Object.assign(useSimulationStore.getInitialState(), useSimulationStore.getState());
const render = (patch: Partial<typeof props> = {}) => { syncServerSnapshot(); return renderToStaticMarkup(React.createElement(QuotationsTreeSidebar, { ...props, ...patch })); };
/** Marcado desde la sección `label` (`data-tree-section`) hasta la siguiente. */
const section = (html: string, label: string) => html.split('data-tree-section="').find((part) => part.startsWith(`${label}"`)) ?? '';

try {
  useSimulationStore.setState({ syncSettings: { ...initial.syncSettings, currentUser: null, authToken: null } });
  // ── 1. Marca, árbol y pie: el mismo cromo que Inicio ──────────────────────────────────────────────────────────────
  const html = render();
  assert.match(html, /^<aside[^>]*aria-label="Cotizaciones, equipo y carpetas"/);
  assert.match(html, /style="width:290px"/, 'ancho inicial del dock de Inicio');
  assert.match(html, /src="\/assets\/electsun-emblem-transparent\.png"/);
  assert.match(html, />SolarSim<\/h2>/);
  assert.match(html, /cursor-col-resize/, 'asa para cambiar el ancho');
  assert.match(html, /Sin Cuenta/, 'pie de cuenta en modo local');
  assert.doesNotMatch(html, /Papelera|Propuestas/);

  // ── 2. «Cotizaciones»: vista general (sin carpetas ocultas), seleccionada sin filtros, con su lista ───────────────
  const all = section(html, 'quotations');
  assert.match(all, /aria-pressed="true"[^>]*>.*?>Cotizaciones<.*?>3<\/span>/, 'seleccionada y con 3 (la de la carpeta oculta no cuenta)');
  assert.match(all, /title="COT-2026-0001 · Residencial Vista Sol"/);
  assert.match(all, /title="Sin número · Sin cliente"/);
  assert.match(all, /title="COT-2026-0003 · Cliente 3"/, 'la de una carpeta visible también está en la vista general');
  assert.doesNotMatch(all, /COT-2026-0004/, 'la de la carpeta oculta no');
  assert.equal((all.match(/draggable="true"/g) ?? []).length, 3, 'cada cotización se arrastra');
  const filtered = section(render({ folderId: 'f-vip' }), 'quotations');
  assert.match(filtered, /aria-pressed="false"[^>]*>.*?>Cotizaciones</, 'con una carpeta activa no está seleccionada');
  assert.match(section(render({ author: 'Luis' }), 'quotations'), /aria-pressed="false"/, 'ni con un autor');
  assert.match(section(render({ selectedId: general.id }), 'quotations'), new RegExp(`aria-current="true"[^>]*title="COT-2026-0001`), 'la seleccionada en el catálogo se marca');

  // ── 3. Equipo: autores distintos (sin duplicar por mayúsculas) con sus cotizaciones de la vista general ───────────
  const team = section(html, 'team');
  assert.match(team, />Ana Pérez<\/span>.*?>1<\/span>/, 'la de la carpeta oculta no cuenta');
  assert.match(team, />Luis<\/span>.*?>2<\/span>/, '«Luis» y «luis» son el mismo miembro');
  assert.doesNotMatch(team, />luis</);
  assert.match(section(render({ author: 'Luis' }), 'team'), /aria-pressed="true"[^>]*>.*?Luis/);

  // ── 4. Carpetas: color, oculta, privada, recuento, edición de administrador y la activa desplegada ───────────────
  const tree = section(html, 'folders');
  assert.match(tree, /Crear Nueva Carpeta \(Admin\)/, 'modo local: administrador');
  assert.equal((tree.match(/title="Editar Carpeta"/g) ?? []).length, 3);
  assert.match(tree, /aria-label="Carpeta privada"/);
  assert.match(tree, /title="Oculta de la vista general de cotizaciones"/);
  assert.match(tree, /color:#3b82f6/);
  assert.match(tree, /Clientes VIP<\/span>.*?>1<\/span>/);
  assert.doesNotMatch(tree, /COT-2026-0003/, 'carpetas plegadas');
  const active = section(render({ folderId: 'f-vip' }), 'folders');
  assert.match(active, /aria-pressed="true"[^>]*>.*?Clientes VIP/);
  assert.match(active, /title="COT-2026-0003 · Cliente 3"/, 'la carpeta activa se despliega con sus cotizaciones');
  assert.match(section(render({ folderId: 'f-empty' }), 'folders'), /Arrastra cotizaciones aquí/);
  assert.match(section(render({ folderId: 'f-empty', readOnly: true }), 'folders'), /Sin cotizaciones/);
  assert.match(section(render({ folders: [] }), 'folders'), /Sin carpetas creadas.*\+ Crear primera carpeta/);

  // Avisos de carpetas (los mismos que Inicio, pieza común): fallo de sincronización y conflicto con sus resoluciones.
  useSimulationStore.setState({
    folderSyncFeedback: 'No se pudieron sincronizar las carpetas.',
    folderChanges: { 'f-vip': { revision: 'r', baseVersion: 1, serverFolder: { ...folders[0], name: 'Clientes VIP (servidor)' } } },
  });
  const notices = section(render(), 'folders');
  assert.match(notices, /role="status"[^>]*>.*No se pudieron sincronizar las carpetas\..*Sincronizar carpetas/);
  assert.match(notices, /role="alert"[^>]*>.*La carpeta «Clientes VIP \(servidor\)» cambió en el servidor\..*Usar versión del servidor.*Guardar mis cambios/);
  useSimulationStore.setState({ folderSyncFeedback: null, folderChanges: {} });
  assert.doesNotMatch(section(render(), 'folders'), /Sincronizar carpetas|cambió en el servidor/, 'sin avisos no se pinta nada');
  assert.match(read('../components/quotations/hub/QuotationsTreeSidebar.tsx'), /<SidebarFolderSyncNotices \/>/);

  // Conflicto de otra cuenta: sin «Editar», con el motivo en un ⓘ.
  useSimulationStore.setState({ folderChanges: { 'f-vip': { revision: 'r', ownerId: 'otra', baseVersion: 1, serverDeleted: true } } });
  const foreign = section(render(), 'folders');
  assert.doesNotMatch(foreign, /Editar la carpeta «Clientes VIP»/);
  assert.match(foreign, /Editar la carpeta «Sin uso»/);
  assert.match(foreign, /aria-label="Conflicto de otra cuenta en «Clientes VIP»"/);
  useSimulationStore.setState({ folderChanges: {} });

  // ── 5. LECTOR: sin crear ni editar carpetas, y nada se arrastra ───────────────────────────────────────────────────
  useSimulationStore.setState({ syncSettings: { ...initial.syncSettings, serverUrl: 'https://qa.example.invalid', authToken: 'synthetic', currentUser: { id: 'u-r', name: 'Lectora', email: 'r@example.invalid', role: 'LECTOR', organizationId: 'org' } } });
  const reader = render({ readOnly: true, folderId: 'f-vip' });
  assert.doesNotMatch(reader, /Crear Nueva Carpeta|Editar Carpeta|draggable="true"/);
  assert.match(reader, /Gestionar equipo/, 'pie de cuenta con sesión');
  assert.match(section(reader, 'team'), /^.*?>Lectora<\/span>/, 'la cuenta actual encabeza Equipo');
} finally {
  useSimulationStore.setState(initial, true);
  syncServerSnapshot();
}

// ── 6. Arrastre: tipo propio, nunca `text/plain`; lo de Inicio (ids de propuestas) no se acepta aquí ──────────────────
{
  const written = new Map<string, string>();
  const transfer = { setData: (type: string, value: string) => { written.set(type, value); }, effectAllowed: 'all' };
  writeQuotationDrag(transfer as unknown as DataTransfer, 'q-9');
  assert.deepEqual([...written], [[QUOTATION_DRAG_MIME, 'q-9']]);
  assert.equal(transfer.effectAllowed, 'move');
  assert.equal(QUOTATION_DRAG_MIME, 'application/x-solarsim-quotation');
  const incoming = (data: Record<string, string>) => ({ types: Object.keys(data), getData: (type: string) => data[type] ?? '' }) as unknown as DataTransfer;
  assert.equal(readQuotationDrag(incoming({ [QUOTATION_DRAG_MIME]: 'q-9' })), 'q-9');
  assert.equal(readQuotationDrag(incoming({ 'text/plain': 'p-1' })), null, 'una propuesta arrastrada desde Inicio no se mueve aquí');
  assert.equal(hasQuotationDrag(incoming({ 'text/plain': 'p-1' })), false);
  assert.equal(hasQuotationDrag(incoming({ [QUOTATION_DRAG_MIME]: '' })), true, 'durante el arrastre solo se ven los tipos');
  // El dock de Inicio lee solo `text/plain`, así que una cotización (sin `text/plain`) nunca se toma por una propuesta.
  const mainDock = read('../components/dashboard/sidebar/SolarCoreTreeSidebar.tsx');
  assert.match(mainDock, /getData\('text\/plain'\)/);
  assert.doesNotMatch(read('../components/quotations/hub/quotationDrag.ts'), /text\/plain/);
  assert.doesNotMatch(read('../components/quotations/hub/QuotationsTreeSidebar.tsx'), /text\/plain/);
  assert.doesNotMatch(read('../components/quotations/hub/QuotationsList.tsx'), /text\/plain/);
}

console.log('testQuotationsTreeSidebar: OK');
