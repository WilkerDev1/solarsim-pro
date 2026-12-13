/**
 * Solo Electsun: el cliente ya no ofrece ni conserva cambiar de organización, invitaciones, membretes locales nuevos ni el
 * modo sin cuenta. Los datos antiguos (membretes de propuestas guardadas) se siguen leyendo.
 */
import './support/cssStub';
import './support/assetStub';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useSimulationStore } from '../store/useSimulationStore';
import { CompanyService } from '../services/companyService';
import { documentCompany } from '../utils/documentTextContext';
import { DEFAULT_LOCAL_COMPANY } from '../types/companyProfile';

const { SidebarAccountFooter } = await import('../components/dashboard/sidebar/SidebarChrome');
const { ProfileSection } = await import('../components/settings/sections/ProfileSection');
const initial = useSimulationStore.getState();
for (const action of ['switchOrganization', 'registerUser', 'updateLocalUserProfile', 'addCompany', 'updateCompany', 'deleteCompany'])
  assert.ok(!(action in initial), `sin ${action}`);
assert.deepEqual(Object.keys(CompanyService).sort(), ['profile', 'saveProfile'], 'ni organizaciones ni invitaciones');

const html = (component: React.FC) => { Object.assign(useSimulationStore.getInitialState(), useSimulationStore.getState()); return renderToStaticMarkup(React.createElement(component)); };
assert.equal(initial.syncSettings.currentUser, null);
assert.doesNotMatch(html(SidebarAccountFooter), /Gestionar empresas|Perfiles|Sin Cuenta|Modo local|Conectar Nube/);
assert.doesNotMatch(html(ProfileSection), /<form|Iniciar Sesión/, 'la única entrada es la puerta');

// Un membrete local de una versión anterior sigue siendo el de las propuestas que lo usan.
const old = { ...DEFAULT_LOCAL_COMPANY, id: 'comp-antiguo', name: 'Membrete antiguo SRL', commercialName: 'Membrete antiguo', isDefault: false };
assert.equal(documentCompany([...initial.companies, old], { companyProfileId: old.id } as never)?.name, 'Membrete antiguo SRL');
console.log('PASS: limpieza multiempresa del cliente.');
process.exit(0);
