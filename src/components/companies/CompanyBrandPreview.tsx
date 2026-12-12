import { issuerDisplayName } from '../../../shared/documentTexts';
import { PDF_COLOR_THEMES } from '../../constants/pdfThemes';
import { companyDocumentSnapshot } from '../../utils/companyDocumentSnapshot';
import type { CompanyProfile } from '../../types';

/** Tema con que nacen las propuestas (`useDocumentLayout`). */
const THEME = PDF_COLOR_THEMES[0];
const today = () => new Date().toLocaleDateString('es-DO', { day: 'numeric', month: 'short', year: 'numeric' }).replace(/ de /g, ' ').replace('.', '');

/** Encabezado y portada de una propuesta nueva con estos datos: los mismos que se copian al crearla. */
export function CompanyBrandPreview({ company }: { company: CompanyProfile }) {
  const document = companyDocumentSnapshot(company);
  const instagram = document.companyInstagram?.replace(/^@/, '');
  const contact = [document.companyPhone, document.companyEmail, document.companyWebsite, instagram && `@${instagram}`].filter(Boolean).join(' · ');
  return (
    <aside className="cb-card cb-preview" aria-labelledby="cb-preview-title">
      <div>
        <h2 id="cb-preview-title">Vista previa</h2>
        <p className="cb-note">Así se imprime en las propuestas nuevas.</p>
      </div>
      <div className="cb-preview-block">
        <span className="cb-preview-label">Encabezado de página</span>
        <div className="cb-sheet" data-testid="brand-preview-header">
          <div className="cb-sheet-band" style={{ background: THEME.primary }}>
            <div>
              <span className="cb-sheet-kicker">Propuesta • P-0142</span>
              <strong>CLIENTE — 8.20 kWp</strong>
              <span>Santo Domingo | {today()}</span>
            </div>
            {document.headerLogoBase64 ? <img src={document.headerLogoBase64} alt="Logo en el encabezado" /> : <strong>{issuerDisplayName(company)}</strong>}
          </div>
          <div className="cb-sheet-accent" style={{ background: THEME.secondary }} />
          <div className="cb-sheet-lines" aria-hidden="true"><i /><i /><i /></div>
          {contact && <div className="cb-sheet-foot">{contact}</div>}
        </div>
      </div>
      <div className="cb-preview-block">
        <span className="cb-preview-label">Portada</span>
        <div className="cb-sheet cb-cover" data-testid="brand-preview-cover">
          <div className="cb-cover-shape" style={{ background: THEME.primary }} aria-hidden="true" />
          <div className="cb-cover-accent" style={{ background: THEME.secondary }} aria-hidden="true" />
          <div className="cb-cover-text">
            {document.coverLogoBase64 ? <img src={document.coverLogoBase64} alt="Logo en la portada" /> : <strong>{issuerDisplayName(company)}</strong>}
            <span className="cb-cover-title" style={{ color: THEME.primary }}>Propuesta de energía solar</span>
            {document.companySlogan && <span>{document.companySlogan}</span>}
          </div>
        </div>
      </div>
      <span className="cb-note">Tema del PDF: {THEME.name.split(' (')[0]}</span>
    </aside>
  );
}
