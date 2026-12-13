import { Globe, Instagram, MapPin, Phone } from 'lucide-react';
import { createDocumentTextContext, issuerDisplayName, resolveDocumentText } from '../../../shared/documentTexts';
import { PDF_COLOR_THEMES } from '../../constants/pdfThemes';
import { companyDocumentSnapshot } from '../../utils/companyDocumentSnapshot';
import { documentLogo } from '../../utils/documentLogo';
import { coverAddressLines, footerAddressLines, instagramHandle, useDocumentFont } from '../pdf/footerAddress';
import type { CompanyProfile } from '../../types';

/** Tema con que nacen las propuestas (`useDocumentLayout`). */
const THEME = PDF_COLOR_THEMES[0];
const today = () => new Date().toLocaleDateString('es-DO', { day: 'numeric', month: 'short', year: 'numeric' }).replace(/ de /g, ' ').replace('.', '');

/**
 * Una propuesta nueva con estos datos: los mismos que se copian al crearla, cada uno donde lo imprime el PDF. Encabezado
 * (`PDFHeaderBanner`: logo o, sin él, nombre y lema) y pie (`PDFFooter`: la dirección) de las páginas; portada
 * (`PDFCoverPage`: teléfono, web, Instagram y el comienzo de la dirección); y el emisor al final de la cotización
 * (`PDFPage2Quotation`: nombre, razón social con el RNC y correo).
 */
export function CompanyBrandPreview({ company }: { company: CompanyProfile }) {
  const document = companyDocumentSnapshot(company);
  // Los mismos textos que resuelve la hoja; la razón social, p. ej., solo sale si hay RNC y no es el nombre escrito de otra forma.
  const context = createDocumentTextContext({ company: { name: issuerDisplayName(company), legalName: company.name, rnc: company.rncOrId } });
  const text = (key: string) => resolveDocumentText(key, { customization: document }, context).text;
  const name = text('company.name');
  const slogan = text('company.slogan');
  const address = text('company.footer');
  const pageCounter = text('footer.pageCounter').replace('{page}', '2').replace('{total}', '8');
  const contact = [text('company.phone'), text('company.website'), instagramHandle(text('company.instagram'))];
  // Recortadas donde las recorta el PDF; aquí ocupan más líneas porque la hoja es más estrecha.
  useDocumentFont();
  const footer = footerAddressLines(address, pageCounter).join(' ');
  const coverAddress = coverAddressLines(address, contact).join(' ');
  const rnc = text('company.rnc');
  const coverLogo = documentLogo(document, 'cover');
  const headerLogo = documentLogo(document, 'header');
  const issuer = (color: string) => (
    <div className="cb-sheet-issuer">
      <strong className="cb-clamp" style={{ color }}>{name}</strong>
      {slogan && <span className="cb-clamp">{slogan}</span>}
    </div>
  );
  return (
    <aside className="cb-card cb-preview" aria-labelledby="cb-preview-title">
      <div>
        <h2 id="cb-preview-title">Vista previa</h2>
        <p className="cb-note">Dónde se imprime cada dato en las propuestas nuevas.</p>
      </div>
      <div className="cb-preview-block">
        <span className="cb-preview-label">Encabezado y pie de página</span>
        <div className="cb-sheet" data-testid="brand-preview-header">
          <div className="cb-sheet-band" style={{ background: THEME.primary }}>
            <div>
              <span className="cb-sheet-kicker">Propuesta • P-0142</span>
              <strong>CLIENTE — 8.20 kWp</strong>
              <span>Santo Domingo | {today()}</span>
            </div>
            {headerLogo ? <img src={headerLogo} alt="Logo en el encabezado" /> : issuer('#fff')}
          </div>
          <div className="cb-sheet-accent" style={{ background: THEME.secondary }} />
          <div className="cb-sheet-lines" aria-hidden="true"><i /><i /><i /></div>
          <div className="cb-sheet-foot"><span>{footer}</span><span>{pageCounter}</span></div>
        </div>
      </div>
      <div className="cb-preview-block">
        <span className="cb-preview-label">Portada</span>
        <div className="cb-sheet" data-testid="brand-preview-cover">
          <div className="cb-cover-hero">
            {coverLogo ? <img src={coverLogo} alt="Logo en la portada" /> : issuer(THEME.primary)}
            <div className="cb-cover-shape" aria-hidden="true" />
            <div className="cb-cover-shape" style={{ background: THEME.primary }} aria-hidden="true" />
          </div>
          <div className="cb-cover-title">CLIENTE</div>
          <div className="cb-sheet-foot cb-cover-contact">
            {contact[0] && <span><Phone size={10} color={THEME.primary} aria-hidden="true" />{contact[0]}</span>}
            {contact[1] && <span><Globe size={10} color={THEME.primary} aria-hidden="true" />{contact[1]}</span>}
            {contact[2] && <span><Instagram size={10} color={THEME.primary} aria-hidden="true" />{contact[2]}</span>}
            {coverAddress && <span><MapPin size={10} color={THEME.secondary} aria-hidden="true" />{coverAddress}</span>}
          </div>
        </div>
      </div>
      <div className="cb-preview-block">
        <span className="cb-preview-label">Al final de la cotización</span>
        <div className="cb-sheet cb-sheet-quote" data-testid="brand-preview-quote">
          {[name, text('quotation.issuerLegalName'), rnc && `${text('quotation.issuerRncLabel')} ${rnc}`, text('company.email')].filter(Boolean).map((text, index) => <span key={index}>{text}</span>)}
        </div>
      </div>
      <span className="cb-note">Tema del PDF: {THEME.name.split(' (')[0]}</span>
    </aside>
  );
}
