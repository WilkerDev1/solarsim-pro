// Dock principal de Inicio (`SolarCoreTreeSidebar`): prueba de caracterización. El cromo que comparte con el dock de
// Cotizaciones (marca, pie de cuenta, asa de ancho y clases del árbol) vive en piezas comunes; el marcado del dock
// principal debe quedar idéntico al de antes de extraerlas (copias doradas en `src/tests/golden/`).
// Regenerar a propósito:  UPDATE_GOLDEN=1 npm test -- SidebarChrome   y revisar el diff de git.
import './support/cssStub';
import './support/assetStub';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useSimulationStore } from '../store/useSimulationStore';
import type { ProjectFolder } from '../types/folder';
import { assertGolden } from './support/golden';

// Import dinámico: el gancho de `assetStub` tiene que estar registrado antes de cargar el `.png` de la marca.
const { SolarCoreTreeSidebar } = await import('../components/dashboard/sidebar/SolarCoreTreeSidebar');
const { FoldersResumeGrid } = await import('../components/dashboard/FoldersResumeGrid');

const folders: ProjectFolder[] = [
  { id: 'f-vip', name: 'Clientes VIP', color: '#3b82f6', createdAt: '2026-11-01T00:00:00.000Z' },
  { id: 'f-hidden', name: 'Archivo', hideFromGeneral: true, visibility: 'private', createdAt: '2026-11-02T00:00:00.000Z' },
];
const project = (id: string, name: string, extra: Record<string, unknown> = {}) => ({ id, client: { name }, authorName: 'Ana Pérez', ...extra });
const projects = [
  project('p-1', 'Residencial Vista Sol'),
  project('p-2', 'Clínica Santa Ana', { folderId: 'f-vip', authorName: 'Luis Gómez' }),
  project('p-3', 'Bodega oculta', { folderId: 'f-hidden' }),
  project('p-4', 'Propuesta borrada', { isDeleted: true }),
];

const initial = { ...useSimulationStore.getState() };
const syncServerSnapshot = () => Object.assign(useSimulationStore.getInitialState(), useSimulationStore.getState());
const render = () => { syncServerSnapshot(); return `${renderToStaticMarkup(React.createElement(SolarCoreTreeSidebar))}\n`; };

try {
  // Modo local (sin cuenta): pie con la empresa activa y la píldora «Sin Cuenta»; carpetas sin edición de administrador.
  // La empresa activa sin configurar es Electsun, no «Mi empresa» (marca de fábrica; decisión del usuario, 2026-12-11).
  useSimulationStore.setState({
    projects: projects as never, folders, folderChanges: {}, folderSyncFeedback: null, activeFolderId: null, activeTeamMemberFilter: null, isTrashActive: false,
    syncSettings: { ...initial.syncSettings, currentUser: null, authToken: null },
  });
  const local = render();
  assertGolden('solar-core-tree-sidebar-local.html', local, 'El dock principal en modo local');

  // Con sesión de ADMIN, una carpeta activa y un filtro de autor: botones de administrador, perfil y selección.
  useSimulationStore.setState({
    activeFolderId: 'f-vip', activeTeamMemberFilter: 'Luis Gómez',
    syncSettings: { ...initial.syncSettings, serverUrl: 'https://qa.example.invalid', authToken: 'synthetic', currentUser: { id: 'u-1', name: 'Ana Pérez', email: 'ana@example.invalid', role: 'ADMIN', organizationId: 'org' } },
  });
  const admin = render();
  assertGolden('solar-core-tree-sidebar-admin.html', admin, 'El dock principal con sesión de ADMIN');

  // Aviso de sincronización de carpetas y un conflicto con el servidor: aviso discreto y las dos resoluciones.
  useSimulationStore.setState({
    folderSyncFeedback: 'No se pudieron sincronizar las carpetas.',
    folderChanges: { 'f-vip': { baseVersion: 1, serverFolder: { ...folders[0], name: 'Clientes VIP (servidor)', version: 2 } } } as never,
  });
  assertGolden('solar-core-tree-sidebar-folder-sync.html', render(), 'El dock principal con avisos de carpetas');

  // Carpeta editada aquí y borrada en el servidor: se puede descartar o conservar como nueva; la de otra cuenta no se ofrece.
  useSimulationStore.setState({ folderChanges: { 'f-vip': { revision: 'r', ownerId: 'u-1', baseVersion: 1, serverDeleted: true } } });
  const deletedNotice = render();
  assert.match(deletedNotice, /La carpeta «[^»]+» se eliminó en el servidor y aquí tiene cambios sin enviar\./);
  assert.match(deletedNotice, />Descartar mi copia<.*>Conservar como carpeta nueva</);
  useSimulationStore.setState({ folderChanges: { 'f-vip': { revision: 'r', ownerId: 'otra', baseVersion: 1, serverDeleted: true } } });
  assert.doesNotMatch(render(), /se eliminó en el servidor/);

  // Conflicto de otra cuenta (borrada o cambiada en el servidor): ni el dock ni la cuadrícula de carpetas ofrecen editarla o
  // eliminarla; un ⓘ dice por qué. Las demás carpetas conservan sus controles.
  const grid = () => { syncServerSnapshot(); return renderToStaticMarkup(React.createElement(FoldersResumeGrid)); };
  const edits = (html: string) => (html.match(/title="Editar Carpeta"/g) ?? []).length;
  useSimulationStore.setState({ folderSyncFeedback: null, folderChanges: {} });
  assert.equal(edits(render()), 2);
  assert.match(grid(), /Editar carpeta Clientes VIP.*Eliminar carpeta Clientes VIP/);
  for (const conflict of [{ serverDeleted: true }, { serverFolder: { ...folders[0], version: 2 } }]) {
    useSimulationStore.setState({ folderChanges: { 'f-vip': { revision: 'r', ownerId: 'otra', baseVersion: 1, ...conflict } } });
    const [dock, cards] = [render(), grid()];
    assert.equal(edits(dock), 1, 'solo la otra carpeta se puede editar');
    assert.doesNotMatch(dock, /cambió en el servidor|Usar versión del servidor/, 'ni se ofrece resolver lo ajeno');
    assert.doesNotMatch(cards, /(Editar|Eliminar) carpeta Clientes VIP/);
    assert.match(cards, /Editar carpeta Archivo.*Eliminar carpeta Archivo/);
    for (const html of [dock, cards]) assert.match(html, /aria-label="Conflicto de otra cuenta en «Clientes VIP»".*Otra cuenta tiene cambios sin resolver en esta carpeta/);
    // Solo un ADMIN tiene la salida para la cuenta que no vuelve; el ⓘ se la menciona.
    for (const html of [dock, cards]) assert.match(html, /aria-label="Descartar los cambios de otra cuenta en «Clientes VIP»"/);
    for (const html of [dock, cards]) assert.match(html, /Como administrador puedes descartar sus cambios/);
    const admin = useSimulationStore.getState().syncSettings;
    useSimulationStore.setState({ syncSettings: { ...admin, currentUser: { ...admin.currentUser!, role: 'EDITOR' } } });
    for (const html of [render(), grid()]) {
      assert.match(html, /Conflicto de otra cuenta en «Clientes VIP»/);
      assert.doesNotMatch(html, /Descartar los cambios de otra cuenta|Como administrador/);
    }
    useSimulationStore.setState({ syncSettings: admin });
    useSimulationStore.setState({ folderChanges: { 'f-vip': { revision: 'r', ownerId: 'u-1', baseVersion: 1, ...conflict } } });
    assert.equal(edits(render()), 2, 'su dueño conserva los controles');
  }
  useSimulationStore.setState({ folderSyncFeedback: null, folderChanges: {} });

  // Propuestas que no suben por la carpeta de otra cuenta: el dock lo dice (la sincronización automática no muestra su
  // mensaje). Ni lo propio, que sale en la pasada siguiente, ni lo ya sincronizado, ni una cuenta de solo lectura.
  const held = /1 propuesta\(s\) sin subir:.*otra cuenta.*mueve la propuesta a otra carpeta/;
  const session = useSimulationStore.getState().syncSettings;
  for (const [ownerId, syncStatus, role, shown] of [['otra', 'pending', 'ADMIN', true], ['u-1', 'pending', 'ADMIN', false], ['otra', 'synced', 'ADMIN', false], ['otra', 'pending', 'LECTOR', false]] as const) {
    useSimulationStore.setState({
      projects: projects.map((p) => (p.id === 'p-2' ? { ...p, organizationId: 'org', syncStatus } : p)) as never,
      folderChanges: { 'f-vip': { revision: 'r', ownerId, baseVersion: 0 } },
      syncSettings: { ...session, currentUser: { ...session.currentUser!, role } },
    });
    assert.equal(held.test(render()), shown, `${ownerId}, ${syncStatus}, ${role}`);
  }
  useSimulationStore.setState({ projects: projects as never, folderChanges: {}, syncSettings: session });

  // Sin carpetas: estado vacío.
  useSimulationStore.setState({ folders: [], activeFolderId: null, activeTeamMemberFilter: null });
  assertGolden('solar-core-tree-sidebar-empty.html', render(), 'El dock principal sin carpetas');

  // Lo que el dock de Cotizaciones reutiliza debe salir de las piezas comunes, no de copias.
  const source = readFileSync(new URL('../components/dashboard/sidebar/SolarCoreTreeSidebar.tsx', import.meta.url), 'utf8');
  for (const piece of ['SidebarBrandHeader', 'SidebarAccountFooter', 'useResizableSidebar', 'SidebarResizeHandle', 'SidebarFolderSyncNotices'])
    assert.match(source, new RegExp(`<?${piece}\\b`), `SolarCoreTreeSidebar usa ${piece}`);
  assert.doesNotMatch(source, /electsunEmblem|Gestionar equipo|Conectar Nube|Usar versión del servidor/, 'la marca, el pie y los avisos de carpetas no se duplican en el dock principal');
} finally {
  useSimulationStore.setState(initial, true);
  syncServerSnapshot();
}

console.log('testSidebarChrome: OK');
