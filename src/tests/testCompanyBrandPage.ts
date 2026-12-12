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
  BRAND_FORM_FIELDS, brandFormValue, brandPageMode, brandSavePatch, canRemoveImage, canRestoreField, createImageReads, editBrandField, factoryBrandValue,
  pendingChanges, readBrandImage, rebaseBrandEdits, restoreBrandValues, saveBrandEdits,
} from '../features/company/companyBrandForm';
import { CompanyBrandPreview } from '../components/companies/CompanyBrandPreview';
import { PDFWatermark } from '../components/pdf/PDFWatermark';
import { companyDocumentSnapshot } from '../utils/companyDocumentSnapshot';
import { mustFinish } from './support/mustFinish';

const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8');
const ORG = 'org-electsun-qa';
/** Perfil confirmado: el servidor envió solo `sent`; el resto lo pone la marca de fábrica. */
const shown = (sent: Partial<CompanyProfile>, version = 6): CompanyProfile => brandedOrganizationCompany({
  ...DEFAULT_LOCAL_COMPANY, ...sent, id: `org-company:${ORG}`, organizationId: ORG, organizationProfileVersion: version, organizationProfileFields: Object.keys(sent),
});

const finish = mustFinish('testCompanyBrandPage');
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

  assert.equal(editBrandField(base, {}, 'address', 'Calle 1\n  Local 2').address, 'Calle 1 Local 2', 'la dirección se imprime en una línea: un salto pegado es un espacio');

  // Marca de agua: el PDF imprime el emblema si está vacía, así que no se ofrece quitarla ni se presenta como ausente.
  const printed = renderToStaticMarkup(createElement(PDFWatermark, { customWatermarkBase64: companyDocumentSnapshot(shown({ name: 'Electsun S.R.L.', watermarkLogoBase64: '' })).watermarkLogoBase64 }));
  assert.ok(printed.includes(ELECTSUN_BUILT_IN_BRAND.watermarkLogoBase64), 'lo que imprime el PDF con la marca de agua vacía');
  const noWatermark = shown({ name: 'Electsun S.R.L.', watermarkLogoBase64: '' });
  assert.equal(brandFormValue(noWatermark, {}, 'watermarkLogoBase64'), ELECTSUN_BUILT_IN_BRAND.watermarkLogoBase64, 'la página enseña lo que se imprime');
  assert.equal(canRestoreField(noWatermark, {}, 'watermarkLogoBase64'), false);
  assert.equal(pendingChanges(restoreBrandValues(noWatermark, {})), 0);
  assert.deepEqual([canRemoveImage('logoBase64'), canRemoveImage('signatureSealBase64'), canRemoveImage('watermarkLogoBase64')], [true, true, false]);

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

    // Sin respuesta del servidor: mensaje en español y marcado como inalcanzable, por la red real de `CompanyService`.
    const realFetch = globalThis.fetch;
    Object.assign(CompanyService, originals);
    globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };
    try {
      const offline = await saveBrandEdits(current()!, { phone: '1' }, deps);
      assert.equal(offline.status, 'error');
      assert.ok(offline.status === 'error' && offline.reason === 'unreachable' && /^No hay conexión con el servidor/.test(offline.error), JSON.stringify(offline));
    } finally { globalThis.fetch = realFetch; }
    CompanyService.profile = async () => ({ success: true, organizationId: ORG, version: server.version, profile: { ...server.profile } });
    // La respuesta se perdió pero el servidor sí guardó: no es un conflicto con otra persona.
    CompanyService.saveProfile = async (_server, _token, profile) => { server.version++; Object.assign(server.profile, profile); return { success: false, error: 'El servidor tardó' }; };
    assert.equal((await saveBrandEdits(current()!, { slogan: 'Guardado sin respuesta' }, deps)).status, 'saved');
    // La sesión expira durante el guardado: el motivo es la sesión, con el texto común.
    CompanyService.saveProfile = async () => {
      store.setState((s) => ({ syncSettings: { ...s.syncSettings, authToken: null } }));
      return { success: false, status: 401, error: 'Sesión no válida o expirada' };
    };
    const expired = await saveBrandEdits(current()!, { phone: '1' }, deps);
    assert.deepEqual(expired, { status: 'error', reason: 'session', error: restrictionText('reauth_required', 'guardar la empresa compartida').message });
    signIn('ADMIN');

    // ── 6. Lo que pinta cada rol ─────────────────────────────────────────────────────────────────────────────────────
    const paint = () => { const initial = store.getInitialState(); Object.assign(initial, store.getState()); return renderToStaticMarkup(createElement(CompanyCenterView)); };
    const admin = paint();
    assert.match(admin, /aria-current="page"[^>]*>.*?Empresa y marca/);
    assert.ok(admin.includes('Cuentas del equipo') && admin.includes('Persona ADMIN') && admin.includes('Administrador'));
    for (const text of ['Identidad', 'Contacto', 'Marca', 'Cotizaciones', 'Nombre comercial', 'Razón social', 'Logo para fondo claro', 'Logo para fondo oscuro', 'Sello o firma', 'Marca de agua', 'Lema', 'Condiciones de pago predeterminadas', 'Restaurar valores de Electsun', 'Vista previa', 'Tema del PDF: Electsun Oficial', 'Descartar', 'Guardar cambios'])
      assert.ok(admin.includes(text), `ADMIN: ${text}`);
    assert.match(admin, /placeholder="Sin RNC: no se imprime"/);
    assert.ok(admin.includes('Quitar logo para fondo claro') && !admin.includes('Quitar marca de agua') && !admin.includes('Sin marca de agua'), 'no se ofrece quitar lo que el PDF sigue imprimiendo');
    assert.match(admin, /<textarea[^>]*id="cb-address"[^>]*rows="2"/, 'la dirección larga se ve entera');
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
  const REJECTED = 'Usa una imagen PNG, JPEG o WebP de hasta 2 MB.';
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4];
  const file = (content: number[] | string, type: string, name = 'logo.png') => new File([typeof content === 'string' ? content : new Uint8Array(content)], name, { type });
  assert.equal((await readBrandImage(file('<html><script>1</script></html>', 'image/png'))).error, REJECTED, 'HTML renombrado a .png');
  assert.equal((await readBrandImage(file('<svg xmlns="http://www.w3.org/2000/svg"/>', 'image/svg+xml', 'logo.svg'))).error, REJECTED);
  assert.equal((await readBrandImage(file('%PDF-1.7 x', 'image/png'))).error, REJECTED);
  assert.equal((await readBrandImage(file('', 'image/png'))).error, REJECTED);
  assert.equal((await readBrandImage(new File([new Uint8Array(png), new Uint8Array(2 * 1024 * 1024)], 'grande.png', { type: 'image/png' }))).error, REJECTED);
  assert.deepEqual(await readBrandImage(file(png, 'image/png')), { dataUrl: `data:image/png;base64,${Buffer.from(png).toString('base64')}` });
  assert.match((await readBrandImage(file([0xff, 0xd8, 0xff, 0xe0, 1, 2], 'image/png'))).dataUrl!, /^data:image\/jpeg;base64,/, 'con el tipo real de sus bytes');
  // Cada imagen tiene su turno: elegir otra, quitarla o restablecerla invalida solo las lecturas anteriores de ese campo.
  const reads = createImageReads();
  const oldLogo = reads.start('logoBase64'), seal = reads.start('signatureSealBase64'), newLogo = reads.start('logoBase64');
  assert.deepEqual([oldLogo(), newLogo(), seal()], [false, true, true]);
  reads.cancel('logoBase64');
  assert.deepEqual([newLogo(), seal()], [false, true]);
  reads.cancel();
  assert.equal(seal(), false);

  // ── 7b. La vista previa enseña cada dato donde lo imprime el PDF ─────────────────────────────────────────────────────
  const preview = (company: CompanyProfile) => renderToStaticMarkup(createElement(CompanyBrandPreview, { company }));
  const block = (html: string, id: string) => html.split(`data-testid="brand-preview-${id}"`)[1].split('data-testid=')[0];
  const contact = shown({ name: 'Electsun S.R.L.', rncOrId: '1-00-00000-1', phone: '809-111-1111', email: 'ventas@example.test', website: 'web.example', instagram: 'qa', address: 'Av. Uno 10 | Piso 2', slogan: 'Lema QA' });
  const withLogo = preview(contact);
  assert.ok(block(withLogo, 'header').includes('Av. Uno 10 | Piso 2') && !/809-111-1111|ventas@|@qa/.test(block(withLogo, 'header')), 'pie de las páginas: la dirección');
  for (const text of ['809-111-1111', 'web.example', '@qa', 'Av. Uno 10']) assert.ok(block(withLogo, 'cover').includes(text), `portada: ${text}`);
  assert.ok(!/Piso 2|ventas@|Lema QA/.test(block(withLogo, 'cover')), 'la portada corta la dirección y no lleva correo; con logo, tampoco el lema');
  for (const text of ['ELECTSUN SRL', 'RNC: 1-00-00000-1', 'ventas@example.test']) assert.ok(block(withLogo, 'quote').includes(text), `cotización: ${text}`);
  assert.ok(!block(withLogo, 'quote').includes('Electsun S.R.L.'), 'la razón social que es el mismo nombre no se repite');
  assert.ok(block(preview({ ...contact, name: 'Otra Razón S.R.L.' }), 'quote').includes('Otra Razón S.R.L.'));
  assert.ok(!block(preview({ ...contact, name: 'Otra Razón S.R.L.', rncOrId: '' }), 'quote').includes('Otra Razón'), 'sin RNC, solo el nombre comercial');
  const withoutLogo = preview({ ...contact, logoBase64: '', logoOnDarkBase64: undefined });
  for (const id of ['header', 'cover']) assert.ok(block(withoutLogo, id).includes('ELECTSUN SRL') && block(withoutLogo, id).includes('Lema QA'), `${id}: sin logo, el nombre y el lema`);

  // ── 8. Sin multiempresa en la interfaz ───────────────────────────────────────────────────────────────────────────────
  const ui = ['CompanyCenterView', 'CompanyBrandPage', 'CompanyBrandPreview', 'TeamAccountsTab'].map((name) => read(`../components/companies/${name}.tsx`)).join('\n') + read('../components/settings/sections/OrganizationSection.tsx');
  assert.ok(!/switchOrganization|acceptInvitation|CompanyService\.(create|list|invit)|addCompany|deleteCompany\b|nvitaci|otras empresas/.test(ui), 'ni cambiar, crear o unirse a organizaciones, ni membretes locales');
  const css = read('../components/companies/company-center.css');
  for (const dead of ['cc-section', 'cc-form', 'cc-status', 'cc-subtitle', 'company-field-wide', 'company-field-hint']) assert.ok(!css.includes(`.${dead}`), `CSS sin uso: ${dead}`);
  const team = read('../components/settings/sections/OrganizationSection.tsx');
  assert.ok(team.includes('roleLabel(member.role)') && team.includes('roleLabel(user.role)'), 'los roles con las etiquetas de la cabecera');
  assert.match(read('../components/companies/CompanyCenterView.tsx'), /<TeamAccountsTab key=\{owner\} registerLeaveGuard=\{registerLeaveGuard\}/, 'la segunda página también protege lo que está a medias');
  finish();
}
run().catch((error) => { console.error(error); process.exit(1); });
