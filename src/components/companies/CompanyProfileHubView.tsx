import { isAdminRole } from '../../../shared/permissions';
import { issuerDisplayName } from '../../../shared/documentTexts';
import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  Building2,
  Plus,
  Users,
  UserRound,
  Check,
  Download,
} from "lucide-react";
import { useSimulationStore } from "../../store/useSimulationStore";
import { useShallow } from 'zustand/react/shallow';
import { DEFAULT_LOCAL_COMPANY, CompanyProfile } from "../../types";
import { brandedOrganizationCompany, sharedProfilePatch } from "../../features/brand/electsunBrand";

/** El perfil compartido se muestra resuelto con la marca de fábrica (lo que el servidor no envía, de fábrica). */
const formCompany = <T extends CompanyProfile | undefined>(company: T): T => (company?.organizationId ? brandedOrganizationCompany(company) : company) as T;
import { CompanyFields } from "./CompanyFields";
import { OrganizationManagement } from "./OrganizationManagement";
import "./company-center.css";
import { draftOwnerKey } from "../../utils/draftOwnerKey";
import { confirmAction } from "../common/confirmAction";
import { useShellMode } from "../../features/shell/useShellMode";

type Section = "profiles" | "organization" | "consultant";
export function CompanyProfileHubView() {
  const store = useSimulationStore(useShallow((s) => ({ companies: s.companies, activeCompanyId: s.activeCompanyId, localUserProfile: s.localUserProfile, sidebarTheme: s.sidebarTheme, sessionGeneration: s.sessionGeneration, workspaceScope: s.workspaceScope, syncSettings: s.syncSettings, saveOrganizationCompanyProfile: s.saveOrganizationCompanyProfile, addCompany: s.addCompany, updateCompany: s.updateCompany, setActiveView: s.setActiveView, updateLocalUserProfile: s.updateLocalUserProfile, deleteCompany: s.deleteCompany, setActiveCompany: s.setActiveCompany })));
  const {
    companies,
    activeCompanyId,
    localUserProfile,
    sidebarTheme,
    sessionGeneration,
  } = store;
  const ownerKey = draftOwnerKey(store.workspaceScope, store.syncSettings);
  const [section, setSection] = useState<Section>("profiles");
  // Móvil: secciones → lista de membretes → editor (o secciones → organización / consultor), un nivel por pantalla.
  const mobile = useShellMode() === "mobile";
  const [mobileLevel, setMobileLevel] = useState<"sections" | "list" | "detail">("sections");
  const [selected, setSelected] = useState(activeCompanyId);
  const [creating, setCreating] = useState(false);
  const initial = formCompany(
    companies.find((company) => company.id === activeCompanyId) || companies[0]);
  const [draft, setDraft] = useState<Partial<CompanyProfile>>({ ...initial });
  const [consultant, setConsultant] = useState({ ...localUserProfile });
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const draftEpoch = useRef(0);
  const organizationLeaveGuard = useRef<(() => Promise<boolean>) | null>(null);
  const consultantDirty =
    JSON.stringify(consultant) !== JSON.stringify(localUserProfile);
  const allowActiveLeave = async () =>
    section === "profiles"
      ? allowLeave()
      : section === "organization"
        ? (organizationLeaveGuard.current?.() ?? true)
        : !consultantDirty ||
          confirmAction({
            title: "Descartar cambios",
            message: "El perfil del consultor tiene cambios sin guardar. ¿Descartarlos?",
            confirmLabel: "Descartar",
            tone: "danger",
          });
  const importInput = useRef<HTMLInputElement>(null);
  const original = formCompany(companies.find((company) => company.id === selected));
  const sharedProfile = !!original?.organizationId;
  const readOnlyProfile = sharedProfile && !isAdminRole(store.syncSettings.currentUser?.role);
  const [saving, setSaving] = useState(false);
  const dirty = creating || JSON.stringify(draft) !== JSON.stringify(original);
  const originalRef = useRef(original);
  useEffect(() => {
    const previous = originalRef.current;
    originalRef.current = original;
    if (original && !creating && JSON.stringify(draft) === JSON.stringify(previous)) setDraft({ ...original });
  }, [original]);
  const allowLeave = async () =>
    !dirty ||
    confirmAction({
      title: "Descartar cambios",
      message: "Tienes cambios sin guardar en este membrete. ¿Descartarlos?",
      confirmLabel: "Descartar",
      tone: "danger",
    });
  useEffect(() => {
    const current = formCompany(
      companies.find((c) => c.id === activeCompanyId) || companies[0]);
    draftEpoch.current++;
    setSelected(current.id);
    setDraft({ ...current });
    setCreating(false);
    setConsultant({ ...localUserProfile });
    setMessage("");
    setError("");
  }, [ownerKey]);
  const select = async (company: CompanyProfile) => {
    if (!(await allowLeave())) return;
    if (mobile) setMobileLevel("detail");
    draftEpoch.current++;
    setSelected(company.id);
    setCreating(false);
    setDraft({ ...formCompany(company) });
    setMessage("");
    setError("");
  };
  const changeSection = async (next: Section): Promise<boolean> => {
    if (next !== section && !(await allowActiveLeave())) return false;
    if (next !== section) setConsultant({ ...localUserProfile });
    if (next !== "profiles" && original) {
      setDraft({ ...original });
      setCreating(false);
    }
    setSection(next);
    setMessage("");
    setError("");
    return true;
  };
  const upload = (
    file: File | undefined,
    field: "logoBase64" | "signatureSealBase64" | "watermarkLogoBase64",
  ) => {
    if (!file) return;
    if (
      !["image/png", "image/jpeg", "image/webp"].includes(file.type) ||
      file.size > 2 * 1024 * 1024
    ) {
      setError("Usa una imagen PNG, JPEG o WebP de hasta 2 MB.");
      return;
    }
    const captured = selected,
      owner = ownerKey,
      uploadEpoch = ++draftEpoch.current;
    const reader = new FileReader();
    reader.onload = () => {
      if (
        draftOwnerKey(useSimulationStore.getState().workspaceScope, useSimulationStore.getState().syncSettings) !== owner ||
        draftEpoch.current !== uploadEpoch
      )
        return;
      setDraft((previous) =>
        previous.id === captured || (!previous.id && creating)
          ? { ...previous, [field]: String(reader.result) }
          : previous,
      );
    };
    reader.onerror = () => {
      if (draftOwnerKey(useSimulationStore.getState().workspaceScope, useSimulationStore.getState().syncSettings) === owner && draftEpoch.current === uploadEpoch)
        setError("No se pudo leer la imagen.");
    };
    reader.readAsDataURL(file);
  };
  const save = async () => {
    if (saving || readOnlyProfile) return;
    const generation = store.sessionGeneration;
    if (!draft.name?.trim()) {
      setError("Completa la razón social para guardar.");
      return;
    }
    const saved = {
      ...draft,
      name: draft.name.trim(),
      rncOrId: draft.rncOrId || "",
      phone: draft.phone || "",
      email: draft.email || "",
      address: draft.address || "",
      isDefault: !!draft.isDefault,
    };
    if (sharedProfile) {
      if (!original?.organizationProfileVersion) return;
      setSaving(true);
      // Solo lo modificado: lo que no se tocó sigue ausente en el servidor y sigue a la marca de fábrica.
      const result = await store.saveOrganizationCompanyProfile(sharedProfilePatch(original, saved), original.organizationProfileVersion);
      if (generation !== useSimulationStore.getState().sessionGeneration) { setSaving(false); return; }
      setSaving(false);
      if (!result.success) { setError(result.error || "No se pudo guardar."); return; }
      setDraft({ ...formCompany(useSimulationStore.getState().companies.find(c => c.id === selected)!) });
    } else if (creating) {
      const id = store.addCompany(
        saved as Omit<CompanyProfile, "id" | "createdAt" | "updatedAt">,
      );
      setSelected(id);
      setCreating(false);
      setDraft({
        ...useSimulationStore.getState().companies.find((c) => c.id === id)!,
      });
    } else {
      store.updateCompany(selected, saved);
      setDraft({
        ...useSimulationStore
          .getState()
          .companies.find((c) => c.id === selected)!,
      });
    }
    setError("");
    setMessage(
      "Membrete guardado. Las propuestas existentes conservan sus datos.",
    );
  };
  const exportProfiles = () => {
    const blob = new Blob(
      [
        JSON.stringify(
          {
            format: "solarsim-company-profiles",
            version: 1,
            companies,
            localUserProfile,
          },
          null,
          2,
        ),
      ],
      { type: "application/json" },
    );
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "solarsim-membretes.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const importProfiles = async (file?: File) => {
    if (!file) return;
    const generation = sessionGeneration;
    try {
      if (file.size > 20 * 1024 * 1024)
        throw new Error("El respaldo supera 20 MB.");
      const data = JSON.parse(await file.text());
      if (
        !data ||
        data.format !== "solarsim-company-profiles" ||
        data.version !== 1 ||
        !Array.isArray(data.companies) ||
        data.companies.length > 50
      )
        throw new Error("Selecciona un respaldo de membretes compatible.");
      if (generation !== useSimulationStore.getState().sessionGeneration)
        return;
      const validated = data.companies.map((company: any) => {
        if (
          !company ||
          typeof company.name !== "string" ||
          !company.name.trim() ||
          company.name.length > 255
        )
          throw new Error("El respaldo contiene un perfil inválido.");
        const safe: any = { name: company.name, isDefault: false };
        for (const key of [
          "commercialName",
          "rncOrId",
          "phone",
          "email",
          "address",
          "website",
          "defaultPaymentTerms",
          "defaultWarrantyNotes",
          "slogan",
          "instagram",
        ]) {
          if (
            company[key] !== undefined &&
            (typeof company[key] !== "string" || company[key].length > 3000)
          )
            throw new Error("Campo inválido en el respaldo.");
          safe[key] = company[key] || "";
        }
        for (const key of ["logoBase64", "signatureSealBase64", "watermarkLogoBase64"]) {
          if (
            company[key] &&
            (typeof company[key] !== "string" ||
              company[key].length > 2800000 ||
              !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(
                company[key],
              ))
          )
            throw new Error("Imagen inválida en el respaldo.");
          safe[key] = company[key] || "";
        }
        for (const key of ["primaryColor", "accentColor"]) {
          if (
            company[key] &&
            (typeof company[key] !== "string" ||
              !/^#[0-9a-f]{6}$/i.test(company[key]))
          )
            throw new Error("Color inválido en el respaldo.");
          safe[key] = company[key];
        }
        return safe;
      });
      validated.forEach((company: any) => store.addCompany(company));
      setMessage(
        validated.length +
          " membretes importados como copias. Los existentes se conservaron.",
      );
      setError("");
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "No se pudo leer el respaldo.",
      );
    }
  };
  const openSection = async (next: Section) => {
    if (!(await changeSection(next))) return;
    if (mobile) setMobileLevel(next === "profiles" ? "list" : "detail");
  };
  const mobileBack = mobileLevel === "detail" && section === "profiles" ? { label: "Membretes", to: "list" as const } : { label: "Empresa", to: "sections" as const };
  return (
    <div className="company-center" data-theme={sidebarTheme} data-mobile-level={mobile ? mobileLevel : undefined}>
      {mobile ? (
        <header>
          {mobileLevel === "sections" ? (
            <h1>Centro empresarial</h1>
          ) : (
            <button type="button" className="cc-back" onClick={() => setMobileLevel(mobileBack.to)}>
              <ArrowLeft size={18} aria-hidden="true" />
              {mobileBack.label}
            </button>
          )}
        </header>
      ) : (
      <header>
        <button
          aria-label="Volver a propuestas"
          onClick={async () => {
            if (await allowActiveLeave()) store.setActiveView("dashboard");
          }}
        >
          <ArrowLeft size={16} />
          Propuestas
        </button>
        <Building2 size={20} className="cc-status" />
        <h1>Centro empresarial</h1>
      </header>
      )}
      <div className="company-center-body">
        <aside>
          <h3>Gestión empresarial</h3>
          <nav aria-label="Centro empresarial" className="cc-sections-nav">
            <button
              aria-current={section === "profiles" ? "page" : undefined}
              onClick={() => void openSection("profiles")}
            >
              <Building2 size={18} />
              Membretes y marcas
            </button>
            <button
              aria-current={section === "organization" ? "page" : undefined}
              onClick={() => void openSection("organization")}
            >
              <Users size={18} />
              Organizaciones y equipo
            </button>
            <button
              aria-current={section === "consultant" ? "page" : undefined}
              onClick={() => void openSection("consultant")}
            >
              <UserRound size={18} />
              Perfil del consultor
            </button>
          </nav>
          {section === "profiles" && (
            <div className="cc-membretes">
              <div className="cc-aside-divider" />
              <div
                className="cc-inline"
                style={{
                  justifyContent: "space-between",
                  padding: "0 8px 12px",
                }}
              >
                <strong>Membretes</strong>
                <button
                  aria-label="Crear membrete"
                  onClick={async () => {
                    if (!(await allowLeave())) return;
                    draftEpoch.current++;
                    setCreating(true);
                    setDraft({
                      ...DEFAULT_LOCAL_COMPANY,
                      id: undefined,
                      name: "",
                      isDefault: false,
                    });
                    setError("");
                    setMessage("");
                    if (mobile) setMobileLevel("detail");
                  }}
                >
                  <Plus size={16} />
                  Nuevo
                </button>
              </div>
              <nav aria-label="Membretes disponibles">
                {companies.map((company) => (
                  <button
                    key={company.id}
                    aria-current={
                      !creating && selected === company.id ? "page" : undefined
                    }
                    onClick={() => select(company)}
                  >
                    <span>
                      <strong>{issuerDisplayName(company)}</strong>
                      <small>
                        {company.organizationId ? "Compartido · " : "Local · "}
                        {company.id === activeCompanyId
                          ? "En uso para nuevas propuestas"
                          : company.isDefault
                            ? "Predeterminado"
                            : company.rncOrId || "Datos fiscales sin completar"}
                      </small>
                    </span>
                  </button>
                ))}
              </nav>
            </div>
          )}
        </aside>
        <main>
          <div className="cc-content">
            {section === "organization" ? (
              <OrganizationManagement
                key={draftOwnerKey(store.workspaceScope, store.syncSettings, true)}
                registerLeaveGuard={(guard) => {
                  organizationLeaveGuard.current = guard;
                }}
              />
            ) : section === "consultant" ? (
              <>
                <h2>Perfil del consultor</h2>
                <p className="cc-explainer">
                  Identidad profesional guardada en este dispositivo. Los
                  permisos de acceso los determina tu cuenta de la organización.
                </p>
                {store.syncSettings.currentUser && (
                  <div className="cc-notice">
                    Cuenta conectada: {store.syncSettings.currentUser.name} ·{" "}
                    {store.syncSettings.currentUser.email}
                  </div>
                )}
                <form
                  className="cc-form"
                  onSubmit={(event) => {
                    event.preventDefault();
                    store.updateLocalUserProfile(consultant);
                    setMessage("Perfil del consultor guardado.");
                  }}
                >
                  <div className="company-fields">
                    {(["name", "roleTitle", "email", "phone"] as const).map(
                      (key, index) => (
                        <label key={key}>
                          {
                            [
                              "Nombre",
                              "Cargo profesional",
                              "Correo",
                              "Teléfono",
                            ][index]
                          }
                          <input
                            value={consultant[key] || ""}
                            type={key === "email" ? "email" : "text"}
                            maxLength={255}
                            onChange={(event) =>
                              setConsultant((previous) => ({
                                ...previous,
                                [key]: event.target.value,
                              }))
                            }
                          />
                        </label>
                      ),
                    )}
                  </div>
                  <div className="cc-actions">
                    <button
                      type="button"
                      disabled={!consultantDirty}
                      onClick={() => setConsultant({ ...localUserProfile })}
                    >
                      Descartar cambios
                    </button>
                    <button
                      className="cc-primary"
                      type="submit"
                      disabled={!consultantDirty}
                    >
                      Guardar perfil
                    </button>
                  </div>
                </form>
              </>
            ) : (
              <>
                <div
                  className="cc-inline"
                  style={{ justifyContent: "space-between" }}
                >
                  <h2>
                    {creating
                      ? "Nuevo membrete"
                      : (original && issuerDisplayName(original)) ||
                        "Membrete de empresa"}
                  </h2>
                  {!creating && selected === activeCompanyId && (
                    <span className="cc-status">
                      <Check size={14} style={{ display: "inline" }} /> En uso
                    </span>
                  )}
                </div>
                <p className="cc-explainer">
                  Define la identidad que se copiará a las nuevas propuestas.
                  Activar un membrete no cambia de organización ni modifica
                  documentos anteriores.
                </p>
                <form
                  className="cc-form"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void save();
                  }}
                >
                  <h3>Identidad y contacto</h3>
                  <CompanyFields draft={draft} setDraft={setDraft} readOnly={readOnlyProfile || saving} />
                  <fieldset disabled={readOnlyProfile || saving} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
                  <section className="cc-section">
                    <h3>Logo y recursos de marca</h3>
                    <p className="cc-explainer">
                      El logo se incorpora a las nuevas propuestas. El sello y
                      los colores se conservan como recursos del perfil.
                    </p>
                    {(["logoBase64", "signatureSealBase64", "watermarkLogoBase64"] as const).map(
                      (field, index) => (
                        <div className="cc-upload" key={field}>
                          {draft[field] && (
                            <img
                              className="cc-logo"
                              src={draft[field]}
                              alt={
                                index === 0
                                  ? "Logo de empresa"
                                  : index === 1 ? "Sello de empresa" : "Marca de agua"
                              }
                            />
                          )}
                          <label>
                            {index === 0 ? "Logo" : index === 1 ? "Sello o firma" : "Marca de agua"}
                            <input
                              type="file"
                              accept="image/png,image/jpeg,image/webp"
                              onChange={(event) => {
                                upload(event.target.files?.[0], field);
                                event.target.value = "";
                              }}
                            />
                          </label>
                          {draft[field] && (
                            <button
                              type="button"
                              onClick={() =>
                                setDraft((previous) => ({
                                  ...previous,
                                  [field]: "",
                                }))
                              }
                            >
                              Quitar {index === 0 ? "logo" : index === 1 ? "sello" : "marca de agua"}
                            </button>
                          )}
                        </div>
                      ),
                    )}
                    <div className="cc-inline">
                      {(["primaryColor", "accentColor"] as const).map(
                        (key, index) => (
                          <label key={key}>
                            {index === 0
                              ? "Color principal"
                              : "Color de acento"}
                            <input
                              type="color"
                              value={
                                draft[key] ||
                                (index === 0 ? "#059669" : "#0284c7")
                              }
                              onChange={(event) =>
                                setDraft((previous) => ({
                                  ...previous,
                                  [key]: event.target.value,
                                }))
                              }
                            />
                          </label>
                        ),
                      )}
                    </div>
                  </section>
                  <section className="cc-section">
                    <h3>Condiciones de la empresa</h3>
                    <p>
                      Notas internas del membrete. Las condiciones de cada
                      propuesta se revisan en su documento.
                    </p>
                    <div className="company-fields">
                      <label>
                        Condiciones de pago
                        <textarea
                          maxLength={1500}
                          value={draft.defaultPaymentTerms || ""}
                          onChange={(event) =>
                            setDraft((previous) => ({
                              ...previous,
                              defaultPaymentTerms: event.target.value,
                            }))
                          }
                        />
                      </label>
                      <label>
                        Notas de garantías y servicio
                        <textarea
                          maxLength={1500}
                          value={draft.defaultWarrantyNotes || ""}
                          onChange={(event) =>
                            setDraft((previous) => ({
                              ...previous,
                              defaultWarrantyNotes: event.target.value,
                            }))
                          }
                        />
                      </label>
                    </div>
                  </section>
                  <div className="cc-section cc-inline">
                    <label>
                      <input
                        type="checkbox"
                        checked={!!draft.isDefault}
                        onChange={(event) =>
                          setDraft((previous) => ({
                            ...previous,
                            isDefault: event.target.checked,
                          }))
                        }
                      />
                      Membrete predeterminado
                    </label>
                  </div>
                  </fieldset>
                  {sharedProfile && <p className="cc-notice">Membrete compartido con todos los miembros de la organización. Solo ADMIN puede modificarlo.</p>}
                  {error && (
                    <div className="cc-notice cc-error" role="alert">
                      {error}
                    </div>
                  )}
                  {/* Con cambios, en el móvil las acciones de guardar quedan fijas abajo (sobre el área segura y el teclado). */}
                  <div className="cc-actions" data-save-bar={dirty ? "" : undefined}>
                    {!creating && !sharedProfile && companies.length > 1 && (
                      <button
                        type="button"
                        className="cc-danger"
                        onClick={async () => {
                          if (
                            !(await confirmAction({
                              title: "Eliminar membrete",
                              message: "¿Eliminar este membrete del dispositivo? Las propuestas existentes se conservan.",
                              confirmLabel: "Eliminar",
                              tone: "danger",
                            }))
                          )
                            return;
                          store.deleteCompany(selected);
                          const next = useSimulationStore
                            .getState()
                            .companies.find(
                              (c) =>
                                c.id ===
                                useSimulationStore.getState().activeCompanyId,
                            )!;
                          setSelected(next.id);
                          setDraft({ ...next });
                          setMessage(
                            "Membrete eliminado; las propuestas se conservaron.",
                          );
                        }}
                      >
                        Eliminar membrete
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={!dirty || readOnlyProfile || saving}
                      onClick={() => {
                        draftEpoch.current++;
                        setCreating(false);
                        setDraft({ ...original });
                        setError("");
                      }}
                    >
                      Descartar cambios
                    </button>
                    <button
                      className="cc-primary"
                      type="submit"
                      disabled={!dirty || readOnlyProfile || saving}
                    >
                      Guardar membrete
                    </button>
                  </div>
                </form>
                {!creating && selected !== activeCompanyId && (
                  <div className="cc-actions">
                    <button
                      disabled={dirty}
                      onClick={() => {
                        store.setActiveCompany(selected);
                        setMessage(
                          "Este membrete se usará en las nuevas propuestas.",
                        );
                      }}
                    >
                      Usar para nuevas propuestas
                    </button>
                  </div>
                )}
                <section className="cc-section">
                  <h3>Respaldo de membretes</h3>
                  <p className="cc-explainer">
                    Exporta los perfiles de este espacio. Al importar se crean
                    copias; no se reemplazan propuestas, cuentas ni permisos.
                  </p>
                  <div className="cc-inline">
                    <button onClick={exportProfiles}>
                      <Download size={16} />
                      Exportar membretes
                    </button>
                    <button onClick={() => importInput.current?.click()}>
                      Importar copias
                    </button>
                    <input
                      ref={importInput}
                      hidden
                      type="file"
                      accept="application/json,.json"
                      onChange={(event) => {
                        void importProfiles(event.target.files?.[0]);
                        event.target.value = "";
                      }}
                    />
                  </div>
                </section>
              </>
            )}
            {message && section !== "organization" && (
              <div className="cc-notice" role="status">
                {message}
              </div>
            )}
          </div>
        </main>
      </div>
    </div>
  );
}
