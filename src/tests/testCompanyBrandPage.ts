// «Empresa y marca»: qué se guarda, restablecer a la marca de fábrica, solo lectura por rol y sin conexión, y el 409.
import './support/cssStub';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useSimulationStore as store } from '../store/useSimulationStore';
import { CompanyService } from '../services/companyService';
import { DEFAULT_LOCAL_COMPANY, type CompanyProfile } from '../types';
import { ELECTSUN_BUILT_IN_BRAND, brandedOrganizationCompany } from '../features/brand/electsunBrand';
import { restrictionText } from '../features/session/cloudAccess';
import {
  BRAND_FORM_FIELDS, brandPageMode, brandSavePatch, canRestoreField, editBrandField, factoryBrandValue, pendingChanges, readBrandImage, rebaseBrandEdits,
  restoreBrandValues, saveBrandEdits,
} from '../features/company/companyBrandForm';

const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8');
const ORG = 'org-electsun-qa';
/** Perfil confirmado: el servidor envió solo `sent`; el resto lo pone la marca de fábrica. */
const shown = (sent: Partial<CompanyProfile>, version = 6): CompanyProfile => brandedOrganizationCompany({
  ...DEFAULT_LOCAL_COMPANY, ...sent, id: `org-company:${ORG}`, organizationId: ORG, organizationProfileVersion: version, organizationProfileFields: Object.keys(sent),
});

async function run() {
  // Dinámico: el CSS de la página necesita `cssStub` ya registrado.
  const { CompanyCenterView } = await import('../components/companies/CompanyCenterView');
  // ── 1. Qué se guarda: la razón social y solo lo modificado ───────────────────────────────────────────────────────────
  const base = shown({ name: 'Electsun S.R.L.', rncOrId: '', phone: '809-000-0000', slogan: '' });
  let edits = editBrandField(base, {}, 'phone', '809-111-1111');
  assert.equal(pendingChanges(edits), 1);
  assert.deepEqual(brandSavePatch(base, edits), { name: 'Electsun S.R.L.', phone: '809-111-1111' }, 'lo que no se tocó sigue ausente en el servidor');
  edits = editBrandField(base, edits, 'phone', '809-000-0000');
  assert.equal(pendingChanges(edits), 0, 'volver al valor mostrado deja de ser un cambio');
  assert.deepEqual(brandSavePatch(base, editBrandField(base, {}, 'website', '')), { name: 'Electsun S.R.L.', website: '' }, 'vaciar un campo lo quita');
  assert.equal(editBrandField(base, {}, 'instagram', '@electsun').instagram, 'electsun', 'la @ la pone el campo');
  assert.ok(!(BRAND_FORM_FIELDS as readonly string[]).some((field) => /color/i.test(field)), 'sin colores de marca en el formulario');

  // ── 2. Restablecer: el valor integrado de Electsun ───────────────────────────────────────────────────────────────────
  assert.equal(canRestoreField(base, {}, 'email'), false, 'un campo ausente en el servidor ya es el de fábrica');
  assert.equal(canRestoreField(base, {}, 'phone'), true);
  assert.equal(canRestoreField(base, {}, 'slogan'), true, 'un campo que ADMIN quitó se puede restablecer');
  const restoredPhone = editBrandField(base, {}, 'phone', factoryBrandValue('phone')!);
  assert.deepEqual(brandSavePatch(base, restoredPhone), { name: 'Electsun S.R.L.', phone: ELECTSUN_BUILT_IN_BRAND.phone });
  for (const field of ['rncOrId', 'signatureSealBase64', 'defaultPaymentTerms'] as const) {
    assert.equal(factoryBrandValue(field), undefined, `${field}: sin valor de fábrica`);
    assert.equal(canRestoreField(base, { [field]: 'x' }, field), false);
  }
  const custom = shown({ name: 'Otra razón', rncOrId: '1-00-00000-1', logoBase64: 'data:image/png;base64,AAAA', defaultPaymentTerms: 'Contado', signatureSealBase64: 'data:image/png;base64,BBBB' });
  const restored = brandSavePatch(custom, restoreBrandValues(custom, { rncOrId: '1-00-00000-2' }));
  assert.deepEqual(restored, { name: 'Electsun S.R.L.', rncOrId: '1-00-00000-2', logoBase64: ELECTSUN_BUILT_IN_BRAND.logoBase64 }, 'restaurar no toca el RNC, el sello ni las condiciones');
  assert.ok(ELECTSUN_BUILT_IN_BRAND.logoBase64.length < 2_800_000 && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(ELECTSUN_BUILT_IN_BRAND.logoBase64), 'la API acepta el logo de fábrica');

  // ── 3. Quién edita ───────────────────────────────────────────────────────────────────────────────────────────────────
  const denied = (reason: Parameters<typeof restrictionText>[0]) => ({ ok: false as const, reason, message: '' });
  const user = { id: 'u', name: 'QA', email: 'qa@example.test', role: 'ADMIN' as const, organizationId: ORG };
  const allowed = { ok: true as const, serverUrl: '', token: 't', user };
  assert.deepEqual(brandPageMode({ role: 'ADMIN', access: allowed, version: 6 }), { mode: 'edit' });
  assert.deepEqual(brandPageMode({ role: 'ADMIN', access: allowed, version: undefined }), { mode: 'locked', reason: 'not_synced' });
  for (const reason of ['offline', 'reauth_required', 'client_outdated'] as const)
    assert.deepEqual(brandPageMode({ role: 'ADMIN', access: denied(reason), version: 6 }), { mode: 'locked', reason }, `ADMIN ${reason}: el formulario sigue a la vista, sin editar`);
  for (const role of ['EDITOR', 'LECTOR', 'VIEWER', undefined] as const)
    assert.equal(brandPageMode({ role, access: allowed, version: 6 }).mode, 'read', `${role}: consulta`);

  // ── 4. Otro ADMIN guardó antes: los cambios propios se conservan sobre lo nuevo y se dice qué coincide ───────────────
  const later = shown({ name: 'Electsun S.R.L.', rncOrId: '', phone: '809-222-2222', email: 'nuevo@example.test', slogan: '' }, 7);
  const mine = { phone: '809-111-1111', slogan: 'Otro lema' };
  assert.deepEqual(rebaseBrandEdits(base, later, mine), { edits: mine, overlapping: ['phone'] });
  assert.deepEqual(rebaseBrandEdits(base, later, { phone: '809-222-2222' }), { edits: {}, overlapping: [] }, 'el mismo cambio ya no está pendiente');

  // ── 5. Guardado con CAS a través del store, con la API sintética ─────────────────────────────────────────────────────
  const originals = { profile: CompanyService.profile, saveProfile: CompanyService.saveProfile };
  const server = { version: 6, profile: { name: 'Electsun S.R.L.', rncOrId: '', phone: '809-000-0000' } as Partial<CompanyProfile> };
  const sent: unknown[] = [];
  CompanyService.profile = async () => ({ success: true, organizationId: ORG, version: server.version, profile: { ...server.profile } });
  CompanyService.saveProfile = async (_server, _token, profile, baseVersion) => {
    sent.push({ profile, baseVersion });
    if (baseVersion !== server.version) return { success: false, status: 409, error: 'Otra persona modificó la empresa. Recarga y revisa antes de guardar.' };
    server.version++;
    Object.assign(server.profile, profile);
    return { success: true, organizationId: ORG, version: server.version, profile: { ...server.profile } };
  };
  const signIn = (role: 'ADMIN' | 'EDITOR' | 'LECTOR') => store.getState().setSyncSettings({ serverUrl: 'https://brand-page.invalid', authToken: `token-${role}`, autoSyncEnabled: false, currentUser: { id: `u-${role}`, name: `Persona ${role}`, email: `${role.toLowerCase()}@example.test`, role, organizationId: ORG, organizationName: 'Electsun S.R.L.' } });
  const current = () => { const found = store.getState().companies.find((company) => company.organizationId === ORG); return found && brandedOrganizationCompany(found); };
  const deps = { save: (patch: Partial<CompanyProfile>, version: number) => store.getState().saveOrganizationCompanyProfile(patch, version), refresh: () => store.getState().syncOrganizationCompanyProfile(), current };
  try {
    signIn('ADMIN');
    await store.getState().syncOrganizationCompanyProfile();
    const first = current()!;
    const saved = await saveBrandEdits(first, { phone: '809-111-1111' }, deps);
    assert.equal(saved.status, 'saved');
    assert.deepEqual(sent, [{ profile: { name: 'Electsun S.R.L.', phone: '809-111-1111' }, baseVersion: 6 }]);
    assert.equal(current()!.organizationProfileVersion, 7);
    assert.equal(current()!.website, ELECTSUN_BUILT_IN_BRAND.website, 'lo ausente sigue a la marca');

    // Otra persona guarda la versión 8 mientras se edita la 7.
    const stale = current()!;
    server.version = 8; server.profile.phone = '809-888-8888'; server.profile.address = 'Dirección nueva';
    const conflict = await saveBrandEdits(stale, { phone: '809-999-9999', slogan: 'Mi lema' }, deps);
    assert.equal(conflict.status, 'conflict');
    assert.ok(conflict.status === 'conflict' && conflict.base.organizationProfileVersion === 8 && conflict.base.address === 'Dirección nueva');
    assert.ok(conflict.status === 'conflict' && conflict.overlapping.join() === 'phone' && conflict.edits.phone === '809-999-9999' && conflict.edits.slogan === 'Mi lema');
    assert.equal(server.profile.phone, '809-888-8888', 'el conflicto no pisa lo del otro');
    const retry = conflict.status === 'conflict' ? await saveBrandEdits(conflict.base, conflict.edits, deps) : conflict;
    assert.equal(retry.status, 'saved', 'revisado, se guarda sobre la versión nueva');
    assert.equal(server.profile.address, 'Dirección nueva');

    const sentBefore = sent.length;
    assert.equal((await saveBrandEdits(current()!, { name: '   ' }, deps)).status, 'error', 'la razón social es obligatoria');
    assert.equal(sent.length, sentBefore, 'y no llega a la API');
    CompanyService.saveProfile = async () => ({ success: false, status: 500, error: 'Fallo QA' });
    assert.deepEqual(await saveBrandEdits(current()!, { phone: '1' }, deps), { status: 'error', error: 'Fallo QA' });

    // ── 6. Lo que pinta cada rol ─────────────────────────────────────────────────────────────────────────────────────
    const paint = () => { const initial = store.getInitialState(); Object.assign(initial, store.getState()); return renderToStaticMarkup(createElement(CompanyCenterView)); };
    const admin = paint();
    assert.match(admin, /aria-current="page"[^>]*>.*?Empresa y marca/);
    assert.ok(admin.includes('Cuentas del equipo') && admin.includes('Persona ADMIN') && admin.includes('Administrador'));
    for (const text of ['Identidad', 'Contacto', 'Marca', 'Cotizaciones', 'Nombre comercial', 'Razón social', 'Logo para fondo claro', 'Logo para fondo oscuro', 'Sello o firma', 'Marca de agua', 'Lema', 'Condiciones de pago predeterminadas', 'Restaurar valores de Electsun', 'Vista previa', 'Tema del PDF: Electsun Oficial', 'Descartar', 'Guardar cambios'])
      assert.ok(admin.includes(text), `ADMIN: ${text}`);
    assert.match(admin, /placeholder="Sin RNC: no se imprime"/);
    assert.ok(!/type="color"/.test(admin), 'sin selectores de color');
    assert.ok(!admin.includes('membrete local'), 'el emisor vigente es el de la organización');
    // Un membrete local de una versión anterior que siga activo se dice y se puede dejar de usar.
    const localId = store.getState().addCompany({ ...DEFAULT_LOCAL_COMPANY, name: 'Membrete antiguo', commercialName: 'Membrete antiguo', isDefault: false });
    store.getState().setActiveCompany(localId);
    assert.match(paint(), /usan el membrete local «Membrete antiguo»[\s\S]*Usar estos datos/);
    store.getState().setActiveCompany(current()!.id);
    for (const role of ['EDITOR', 'LECTOR'] as const) {
      signIn(role);
      await store.getState().syncOrganizationCompanyProfile();
      const html = paint();
      assert.ok(html.includes('Mi cuenta') && !html.includes('Cuentas del equipo'), `${role}: la segunda pestaña es «Mi cuenta»`);
      assert.ok(!/<(input|textarea|form)\b/.test(html) && !html.includes('Guardar cambios') && !html.includes('Reemplazar'), `${role}: solo lectura`);
      assert.ok(html.includes('Sin RNC · no se imprime') && html.includes('Solo un administrador modifica la marca.'));
    }
  } finally {
    Object.assign(CompanyService, originals);
  }

  // ── 7. Imágenes ──────────────────────────────────────────────────────────────────────────────────────────────────────
  assert.equal((await readBrandImage({ type: 'image/svg+xml', size: 10 } as File)).error, 'Usa una imagen PNG, JPEG o WebP de hasta 2 MB.');
  assert.equal((await readBrandImage({ type: 'image/png', size: 2 * 1024 * 1024 + 1 } as File)).error, 'Usa una imagen PNG, JPEG o WebP de hasta 2 MB.');

  // ── 8. Sin multiempresa en la interfaz ───────────────────────────────────────────────────────────────────────────────
  const ui = ['CompanyCenterView', 'CompanyBrandPage', 'CompanyBrandPreview', 'TeamAccountsTab'].map((name) => read(`../components/companies/${name}.tsx`)).join('\n') + read('../components/settings/sections/OrganizationSection.tsx');
  assert.ok(!/switchOrganization|acceptInvitation|CompanyService\.(create|list|invit)|addCompany|deleteCompany\b|nvitaci/.test(ui), 'ni cambiar, crear o unirse a organizaciones, ni membretes locales');
  console.log('testCompanyBrandPage: OK');
}
run().catch((error) => { console.error(error); process.exit(1); });
