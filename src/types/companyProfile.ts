export interface CompanyProfile {
  id: string;
  dataVersion?: number;
  /** Server organization profile, read-only locally and updated through CAS. */
  organizationId?: string;
  organizationProfileVersion?: number;
  /**
   * Campos que envió el servidor en el perfil confirmado. Un campo de la marca que no está en la lista usa la marca de
   * fábrica; uno enviado vacío es un dato que ADMIN quitó (`src/features/brand/electsunBrand.ts`).
   */
  organizationProfileFields?: string[];
  /**
   * Solo en memoria, nunca se guarda: este emisor representa al membrete local de fábrica sin configurar, y su nombre de
   * marcador («Mi empresa») guardado en una propuesta o plantilla es una copia automática.
   */
  factoryPlaceholderName?: string;
  /** Logo para fondos oscuros (banda de color de la cabecera del PDF). Solo lo aporta la marca de fábrica. */
  logoOnDarkBase64?: string;
  slogan?: string;
  instagram?: string;
  watermarkLogoBase64?: string;
  name: string;
  commercialName?: string;
  rncOrId: string;
  phone: string;
  email: string;
  address: string;
  website?: string;
  logoBase64?: string;
  signatureSealBase64?: string;
  primaryColor?: string;
  accentColor?: string;
  defaultPaymentTerms?: string;
  defaultWarrantyNotes?: string;
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface LocalUserProfile {
  name: string;
  email: string;
  roleTitle: string;
  phone?: string;
  avatarBase64?: string;
  activeCompanyId?: string;
}

export const DEFAULT_LOCAL_COMPANY: CompanyProfile = {
  id: 'comp-default-rd',
  dataVersion: 1,
  name: 'Mi empresa',
  commercialName: '',
  rncOrId: '',
  phone: '',
  email: '',
  address: '',
  website: '',
  primaryColor: '#059669', // Emerald 600
  accentColor: '#0284c7',  // Sky 600
  defaultPaymentTerms: '',
  defaultWarrantyNotes: '',
  isDefault: true,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

export const DEFAULT_LOCAL_USER: LocalUserProfile = {
  name: 'Consultor Solar',
  email: '',
  roleTitle: 'Ingeniero / Consultor Fotovoltaico',
  phone: '',
  activeCompanyId: 'comp-default-rd',
};
