import { Fragment, useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { CircleCheck, CloudOff, RotateCcw, Trash2, Upload } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { issuerDisplayName } from '../../../shared/documentTexts';
import { PDF_COLOR_THEMES } from '../../constants/pdfThemes';
import type { CompanyProfile } from '../../types';
import { brandedOrganizationCompany, resolveIssuerCompany } from '../../features/brand/electsunBrand';
import {
  BRAND_IMAGE_ACCEPT, brandFormValue, brandPageMode, canRemoveImage, canRestoreField, createImageReads, editBrandField, editedCompany, factoryBrandValue, pendingChanges, readBrandImage,
  rebaseBrandEdits, restoreBrandValues, saveBrandEdits, type BrandEdits, type BrandFormField, type BrandImageField,
} from '../../features/company/companyBrandForm';
import { restrictionText, type CloudAccessReason } from '../../features/session/cloudAccess';
import { useCloudAccess } from '../../features/session/useCloudAccess';
import { useShellMode } from '../../features/shell/useShellMode';
import { useSimulationStore } from '../../store/useSimulationStore';
import { confirmAction } from '../common/confirmAction';
import { InfoTip } from '../simulator/params/ui/InfoTip';
import { CompanyBrandPreview } from './CompanyBrandPreview';
import { waitForSave, type RegisterLeaveGuard } from '../../features/shell/viewLeaveGuard';

const FORM_ID = 'company-brand-form';
const LABELS: Record<BrandFormField, string> = {
  commercialName: 'Nombre comercial', name: 'Razón social', rncOrId: 'RNC', phone: 'Teléfono', email: 'Correo', instagram: 'Instagram', website: 'Sitio web',
  address: 'Dirección', logoBase64: 'Logo para fondo claro', signatureSealBase64: 'Sello o firma', watermarkLogoBase64: 'Marca de agua', slogan: 'Lema',
  defaultPaymentTerms: 'Condiciones de pago predeterminadas',
};
const LIMITS: Partial<Record<BrandFormField, number>> = { rncOrId: 32, phone: 100, address: 500, defaultPaymentTerms: 1500 };
const BLOCKED: Record<CloudAccessReason | 'not_synced', string> = {
  offline: 'Sin conexión', reauth_required: 'Sesión expirada', signed_out: 'Sin sesión', client_outdated: 'Actualiza SolarSim', read_only: 'Solo lectura', not_synced: 'Sin sincronizar',
};
const IMAGES: { field: BrandImageField; empty: string }[] = [
  { field: 'logoBase64', empty: 'Sin logo' },
  { field: 'signatureSealBase64', empty: 'Sin sello' },
  // Nunca vacía: sin una propia, el PDF imprime el emblema de Electsun.
  { field: 'watermarkLogoBase64', empty: '' },
];
const lower = (field: BrandFormField) => LABELS[field].toLocaleLowerCase('es');

const organizationCompany = (): CompanyProfile | undefined => {
  const { companies, syncSettings } = useSimulationStore.getState();
  const found = companies.find((company) => !!company.organizationId && company.organizationId === syncSettings.currentUser?.organizationId);
  return found && brandedOrganizationCompany(found);
};

const Tip = ({ text, label, below }: { text: string; label: string; below?: boolean }) => <span className="cb-tip"><InfoTip text={text} label={label} side={below ? 'below-start' : undefined} /></span>;

/** «Empresa y marca»: ADMIN edita el perfil de Electsun con CAS; los demás lo consultan. */
export function CompanyBrandPage({ registerLeaveGuard }: { registerLeaveGuard: RegisterLeaveGuard }) {
  const store = useSimulationStore(useShallow((s) => ({
    companies: s.companies, activeCompanyId: s.activeCompanyId, user: s.syncSettings.currentUser, setActiveCompany: s.setActiveCompany,
    sync: s.syncOrganizationCompanyProfile, requestSignIn: s.requestSignIn, openUpdateModal: s.openUpdateModal,
  })));
  const access = useCloudAccess();
  const mobile = useShellMode() === 'mobile';
  const shared = store.companies.find((company) => !!company.organizationId && company.organizationId === store.user?.organizationId);
  const issuer = resolveIssuerCompany(store);
  // Sin el perfil de la organización (sin sesión o sin sincronizar) se muestra lo que imprimen las propuestas nuevas.
  const confirmed = shared ? brandedOrganizationCompany(shared) : issuer;
  const [{ base, edits }, setForm] = useState<{ base: CompanyProfile; edits: BrandEdits }>({ base: confirmed, edits: {} });
  const [notice, setNotice] = useState<{ text: string; error: boolean; /** Deja de ser cierto al volver a conectar. */ transient?: boolean } | null>(null);
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);
  /** Lo último que se quedó sin respuesta del servidor: «Reintentar» lo repite. */
  const [unreachable, setUnreachable] = useState<'sync' | 'save' | null>(null);
  const savingRef = useRef(false);
  /** Guardado en vuelo: si terminó guardando todo. */
  const pendingSave = useRef<Promise<boolean> | null>(null);
  const form = useRef({ base, edits });
  form.current = { base, edits };
  const mounted = useRef(true);
  const [reads] = useState(createImageReads);
  const noticeRef = useRef<HTMLParagraphElement>(null);
  // En el móvil se guarda desde la barra inferior: el resultado, arriba, se trae a la vista.
  useEffect(() => { if (notice) noticeRef.current?.scrollIntoView({ block: 'nearest' }); }, [notice]);
  const version = confirmed.organizationProfileVersion;
  const page = brandPageMode({ role: store.user?.role, access, version });
  const dirty = pendingChanges(edits) > 0;
  const editable = page.mode === 'edit' && !saving;

  const reportRebase = (nextVersion: number | undefined, overlapping: BrandFormField[]) => setNotice({
    error: true,
    text: `Otra persona guardó la versión ${nextVersion ?? 'nueva'}. Tus cambios siguen aquí, sin guardar.${overlapping.length ? ` También cambió: ${overlapping.map((field) => LABELS[field]).join(', ')}.` : ''} Revísalos y vuelve a guardar.`,
  });

  // Perfil confirmado nuevo (sincronización u otro ADMIN): lo no tocado se actualiza; las ediciones se conservan.
  useEffect(() => {
    if (savingRef.current || confirmed === form.current.base) return;
    const pending = form.current;
    const rebased = rebaseBrandEdits(pending.base, confirmed, pending.edits);
    setForm({ base: confirmed, edits: rebased.edits });
    if (pendingChanges(rebased.edits) && pending.base.organizationProfileVersion !== confirmed.organizationProfileVersion) reportRebase(confirmed.organizationProfileVersion, rebased.overlapping);
  }, [confirmed]);

  const refresh = async () => {
    setSyncing(true);
    // Una sincronización simultánea (arranque, otra ventana) descarta la anterior: solo dos fallos son un fallo.
    const ok = (await store.sync()).success || (await store.sync()).success;
    if (!mounted.current) return;
    setSyncing(false);
    setUnreachable(ok ? null : 'sync');
    if (ok) setNotice((current) => (current?.transient ? null : current));
  };
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  // Al abrir la página y al recuperar la sesión o la conexión.
  useEffect(() => { if (access.ok) void refresh(); }, [access.ok]);

  useEffect(() => {
    registerLeaveGuard(dirty ? async () => {
      // Con el PATCH ya enviado no hay nada que descartar: se sale si guarda y solo se pregunta si falla.
      if (pendingSave.current && await waitForSave(pendingSave.current)) return true;
      return confirmAction({
        title: 'Descartar cambios', message: 'Hay cambios sin guardar en «Empresa y marca». ¿Descartarlos?', confirmLabel: 'Descartar', tone: 'danger',
      });
    } : null);
    return () => registerLeaveGuard(null);
  }, [dirty, registerLeaveGuard]);

  const edit = (field: BrandFormField, value: string) => {
    setForm((current) => ({ ...current, edits: editBrandField(current.base, current.edits, field, value) }));
    setNotice((current) => (current?.error ? current : null));
  };
  const discard = () => { reads.cancel(); setForm({ base: confirmed, edits: {} }); setNotice(null); };
  const save = async () => {
    if (!editable || !dirty || pendingSave.current) return;
    pendingSave.current = sendSave();
    try { await pendingSave.current; } finally { pendingSave.current = null; }
  };
  const sendSave = async (): Promise<boolean> => {
    reads.cancel();
    savingRef.current = true;
    setSaving(true);
    setNotice(null);
    const result = await saveBrandEdits(base, edits, {
      save: (patch, baseVersion) => useSimulationStore.getState().saveOrganizationCompanyProfile(patch, baseVersion),
      refresh: () => useSimulationStore.getState().syncOrganizationCompanyProfile(),
      current: organizationCompany,
    });
    savingRef.current = false;
    if (!mounted.current) return result.status === 'saved';
    setSaving(false);
    if (result.status === 'saved') {
      setUnreachable(null);
      setForm({ base: result.base, edits: {} });
      setNotice({ text: 'Cambios guardados. Las propuestas existentes conservan sus datos.', error: false });
    } else if (result.status === 'conflict') {
      setUnreachable(null);
      setForm({ base: result.base, edits: result.edits });
      reportRebase(result.base.organizationProfileVersion, result.overlapping);
    } else {
      setUnreachable(result.reason === 'unreachable' ? 'save' : null);
      // Una sesión expirada es una restricción con su propia salida («Iniciar sesión»), no un error de los datos.
      setNotice({ text: result.error, error: result.reason !== 'session', transient: !!result.reason });
    }
    return result.status === 'saved';
  };
  /** Cambia un campo con su botón, que desaparece: con teclado (o ratón) el foco pasa al campo; al tocar, no abre el teclado. */
  const replace = (field: BrandFormField, value: string, event: MouseEvent) => {
    if (IMAGES.some((image) => image.field === field)) reads.cancel(field as BrandImageField);
    edit(field, value);
    if (event.detail === 0 || !mobile) document.getElementById(`cb-${field}`)?.focus();
  };
  const upload = async (field: BrandImageField, file: File | undefined) => {
    if (!file) return;
    const current = reads.start(field);
    const { dataUrl, error } = await readBrandImage(file);
    if (!mounted.current || !current()) return;
    if (dataUrl === undefined) setNotice({ text: error, error: true });
    else { edit(field, dataUrl); setNotice(null); }
  };

  const blocked = page.mode === 'locked' ? page.reason : access.ok ? (version && !unreachable ? null : 'not_synced' as const) : access.reason;
  const blockedAction = blocked === 'reauth_required' || blocked === 'signed_out' ? { label: 'Iniciar sesión', run: store.requestSignIn }
    : blocked === 'client_outdated' ? { label: 'Buscar actualización', run: store.openUpdateModal }
    : blocked === 'not_synced' ? { label: syncing ? 'Sincronizando…' : 'Reintentar', run: () => void (unreachable === 'save' && dirty ? save() : refresh()) } : null;
  const count = pendingChanges(edits);
  const status = (
    <div className="cb-status" role="status">
      {blocked ? <CloudOff size={14} aria-hidden="true" /> : <CircleCheck size={14} className="cb-ok" aria-hidden="true" />}
      <span className={blocked ? 'cb-blocked' : 'cb-ok'}>{blocked ? BLOCKED[blocked] : 'Sincronizado'}{version ? ` · versión ${version}` : ''}</span>
      {page.mode === 'locked' && <span>· solo lectura</span>}
      {page.mode === 'locked' && page.reason !== 'not_synced' && <Tip below label="Por qué no se puede editar" text={restrictionText(page.reason, 'cambiar la marca').message} />}
      {count > 0 && <span>· {count === 1 ? '1 cambio sin guardar' : `${count} cambios sin guardar`}</span>}
      {blockedAction && <button type="button" className="cb-link" disabled={syncing || saving} onClick={blockedAction.run}>{blockedAction.label}</button>}
    </div>
  );
  const actions = (
    <div className="cb-actions" data-save-bar={mobile ? '' : undefined}>
      <button type="button" disabled={!dirty || saving} onClick={discard}>Descartar</button>
      <button type="submit" form={FORM_ID} className="cc-primary" disabled={!dirty || !editable}>{saving ? 'Guardando…' : 'Guardar cambios'}</button>
    </div>
  );

  const preview = editedCompany(base, edits);
  const restorable = (field: BrandFormField) => page.mode === 'edit' && canRestoreField(base, edits, field);
  const restoreProps = (field: BrandFormField) => ({
    type: 'button' as const, disabled: !editable, 'aria-label': `Restablecer ${lower(field)}`, title: 'Volver al valor de Electsun',
    onClick: (event: MouseEvent) => replace(field, factoryBrandValue(field)!, event),
  });
  const text = (field: BrandFormField, options: { type?: string; placeholder?: string; tip?: ReactNode; optional?: boolean; wide?: boolean; prefix?: string; required?: boolean; lines?: number } = {}) => {
    const id = `cb-${field}`;
    const value = field === 'instagram' ? brandFormValue(base, edits, field).replace(/^@/, '') : brandFormValue(base, edits, field);
    const common = { id, value, placeholder: options.placeholder, required: options.required, readOnly: !editable, maxLength: LIMITS[field] ?? 255, autoComplete: 'off' };
    // Varias líneas solo para verlo entero: sigue siendo un dato de una línea, así que Intro envía como en los demás.
    const input = options.lines
      ? <textarea {...common} className="cb-lines" rows={options.lines} onChange={(event) => edit(field, event.target.value)}
          onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }} />
      : <input {...common} type={options.type ?? 'text'} onChange={(event) => edit(field, event.target.value)} />;
    return (
      <div className={`cb-field${options.wide ? ' cb-wide' : ''}`}>
        <div className="cb-label">
          <label htmlFor={id}>{LABELS[field]}{options.optional && <span className="cb-optional"> (opcional)</span>}</label>
          {options.tip}
          {restorable(field) && <button {...restoreProps(field)} className="cb-reset">Restablecer</button>}
        </div>
        {options.prefix ? <div className="cb-prefixed"><span aria-hidden="true">{options.prefix}</span>{input}</div> : input}
      </div>
    );
  };
  const darkLogo = preview.logoOnDarkBase64 || preview.logoBase64;
  const darkLogoFrame = <div className="cb-image" style={{ background: PDF_COLOR_THEMES[0].primary, borderColor: PDF_COLOR_THEMES[0].primary }}>{darkLogo ? <img src={darkLogo} alt="Logo para fondo oscuro" /> : <span className="cb-on-color">Sin logo</span>}</div>;
  const darkLogoField = (
    <div className="cb-field" data-brand-image="logoOnDark">
      <div className="cb-label"><span>Logo para fondo oscuro</span><Tip label="Dónde se usa el logo para fondo oscuro" text="Va sobre la banda de color del encabezado del PDF. El blanco de Electsun acompaña al logo de fábrica; si reemplazas el logo para fondo claro, el encabezado usa ese mismo." /></div>
      {darkLogoFrame}
      <span className="cb-image-note">{preview.logoOnDarkBase64 ? 'De fábrica' : preview.logoBase64 ? 'Usa el logo para fondo claro' : 'Se imprime el nombre comercial'}</span>
    </div>
  );
  const datum = (label: string, value: string, options: { wide?: boolean; empty?: string } = {}) => (
    <div className={`cb-datum${options.wide ? ' cb-wide' : ''}`}><dt>{label}</dt><dd className={value ? undefined : 'cb-empty'}>{value || options.empty || 'Sin datos'}</dd></div>
  );
  const shownInstagram = (base.instagram ?? '').replace(/^@/, '');

  return (
    <>
      <div className="cb-title">
        <div>
          <div className="cb-heading">
            <h1>Empresa y marca</h1>
            {page.mode === 'read' && <Tip below label="Quién puede cambiar la marca" text="Solo un administrador modifica la marca." />}
          </div>
          {status}
          {shared && issuer.id !== shared.id && (
            <div className="cb-status">
              <span>En este equipo las propuestas nuevas usan el membrete local «{issuerDisplayName(issuer)}».</span>
              <button type="button" className="cb-link" onClick={() => store.setActiveCompany(shared.id)}>Usar estos datos</button>
            </div>
          )}
          {notice && <p ref={noticeRef} className={notice.error ? 'cb-message cb-message-error' : 'cb-message'} role={notice.error ? 'alert' : 'status'}>{notice.text}</p>}
        </div>
        {page.mode !== 'read' && !mobile && actions}
      </div>

      <div className="cb-layout">
        {page.mode === 'read' ? (
          <div className="cb-card cb-main">
            <section aria-labelledby="cb-identity">
              <h2 id="cb-identity">Identidad</h2>
              <dl className="cb-grid">
                {datum('Nombre comercial', base.commercialName ?? '', { empty: 'Se imprime la razón social' })}
                {datum('Razón social', base.name)}
                {datum('RNC', base.rncOrId, { empty: 'Sin RNC · no se imprime' })}
              </dl>
            </section>
            <section aria-labelledby="cb-contact">
              <h2 id="cb-contact">Contacto</h2>
              <dl className="cb-grid">
                {datum('Teléfono', base.phone)}
                {datum('Correo', base.email)}
                {datum('Instagram', shownInstagram && `@${shownInstagram}`)}
                {datum('Sitio web', base.website ?? '')}
                {datum('Dirección', base.address, { wide: true })}
              </dl>
            </section>
            <section aria-labelledby="cb-brand">
              <h2 id="cb-brand">Marca</h2>
              <div className="cb-images">
                {IMAGES.map(({ field, empty }) => (
                  <Fragment key={field}>
                    <figure data-brand-image={field}>
                      <figcaption>{LABELS[field]}</figcaption>
                      {brandFormValue(base, {}, field) ? <div className="cb-image"><img src={brandFormValue(base, {}, field)} alt={LABELS[field]} /></div> : <div className="cb-image cb-image-empty">{empty}</div>}
                    </figure>
                    {field === 'logoBase64' && <figure data-brand-image="logoOnDark"><figcaption>Logo para fondo oscuro</figcaption>{darkLogoFrame}</figure>}
                  </Fragment>
                ))}
              </div>
              <dl>{datum('Lema', base.slogan ?? '')}</dl>
            </section>
            <section aria-labelledby="cb-quotes">
              <h2 id="cb-quotes">Cotizaciones</h2>
              <dl>{datum('Condiciones de pago predeterminadas', base.defaultPaymentTerms ?? '', { empty: 'Sin condiciones predeterminadas' })}</dl>
            </section>
          </div>
        ) : (
          <form id={FORM_ID} className="cb-card cb-main" aria-label="Empresa y marca" onSubmit={(event) => { event.preventDefault(); void save(); }}>
            <section aria-labelledby="cb-identity">
              <h2 id="cb-identity">Identidad</h2>
              <div className="cb-grid">
                {text('commercialName', { placeholder: 'Se imprime la razón social' })}
                {text('name', { required: true })}
                {text('rncOrId', { optional: true, placeholder: 'Sin RNC: no se imprime', tip: <Tip label="Sobre el RNC" text="Si lo completas, se imprime junto a la razón social en la página de cotización de las propuestas y en las cotizaciones." /> })}
              </div>
            </section>
            <section aria-labelledby="cb-contact">
              <h2 id="cb-contact">Contacto</h2>
              <div className="cb-grid">
                {text('phone', { type: 'tel' })}
                {text('email', { type: 'email' })}
                {text('instagram', { prefix: '@' })}
                {text('website')}
                {text('address', { wide: true, lines: 2 })}
              </div>
            </section>
            <section aria-labelledby="cb-brand">
              <div className="cb-heading">
                <h2 id="cb-brand">Marca</h2>
                <Tip label="Formatos de imagen" text="PNG, JPEG o WebP de hasta 2 MB. Mejor con fondo transparente." />
              </div>
              <div className="cb-images">
                {IMAGES.map(({ field, empty }) => {
                  const value = brandFormValue(base, edits, field);
                  return (
                    <Fragment key={field}>
                    <div className="cb-field" data-brand-image={field}>
                      <div className="cb-label"><span>{LABELS[field]}{field === 'signatureSealBase64' && <span className="cb-optional"> (opcional)</span>}</span></div>
                      {value ? <div className="cb-image"><img src={value} alt={LABELS[field]} /></div> : <div className="cb-image cb-image-empty">{empty}</div>}
                      <div className="cb-image-actions">
                        <label className="cb-upload" data-disabled={!editable || undefined}>
                          <Upload size={14} aria-hidden="true" data-optional={value ? '' : undefined} />
                          <span>{value ? 'Reemplazar' : 'Subir imagen'}</span>
                          <input id={`cb-${field}`} type="file" aria-label={`${value ? 'Reemplazar' : 'Subir'} ${lower(field)}`} accept={BRAND_IMAGE_ACCEPT} disabled={!editable}
                            onChange={(event) => { void upload(field, event.target.files?.[0]); event.target.value = ''; }} />
                        </label>
                        {restorable(field) && <button {...restoreProps(field)}><RotateCcw size={14} aria-hidden="true" /></button>}
                        {value && canRemoveImage(field) && <button type="button" aria-label={`Quitar ${lower(field)}`} title={`Quitar ${lower(field)}`} disabled={!editable} onClick={(event) => replace(field, '', event)}><Trash2 size={14} aria-hidden="true" /></button>}
                      </div>
                    </div>
                    {field === 'logoBase64' && darkLogoField}
                    </Fragment>
                  );
                })}
              </div>
              <div className="cb-grid cb-grid-half">{text('slogan', { tip: <Tip label="Dónde se imprime el lema" text="Acompaña al nombre en el encabezado y la portada del PDF cuando no hay logo." /> })}</div>
            </section>
            <section aria-labelledby="cb-quotes">
              <h2 id="cb-quotes">Cotizaciones</h2>
              <div className="cb-field">
                <div className="cb-label">
                  <label htmlFor="cb-defaultPaymentTerms">{LABELS.defaultPaymentTerms}</label>
                  <Tip label="Cómo se usan las condiciones de pago" text="Se copian en las cotizaciones que se crean desde una propuesta. En cada cotización se pueden cambiar." />
                </div>
                <textarea id="cb-defaultPaymentTerms" rows={3} maxLength={LIMITS.defaultPaymentTerms} readOnly={!editable} value={brandFormValue(base, edits, 'defaultPaymentTerms')} onChange={(event) => edit('defaultPaymentTerms', event.target.value)} />
              </div>
            </section>
            <div className="cb-restore">
              <button type="button" disabled={!editable} onClick={() => { reads.cancel(); setForm((current) => ({ ...current, edits: restoreBrandValues(current.base, current.edits) })); setNotice(null); }}>
                <RotateCcw size={16} aria-hidden="true" />
                Restaurar valores de Electsun
              </button>
              <Tip label="Qué restaura este botón" text="Rellena nombre, contacto, logos y lema con los valores de fábrica. No cambia el RNC, el sello ni las condiciones de pago, y nada se guarda hasta pulsar «Guardar cambios»." />
            </div>
          </form>
        )}
        <CompanyBrandPreview company={preview} />
      </div>
      {page.mode !== 'read' && mobile && dirty && actions}
    </>
  );
}
