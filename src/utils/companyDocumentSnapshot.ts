import { DEFAULT_DOCUMENT_CUSTOMIZATION } from "../constants/defaultDocumentCustomization";
import { issuerDisplayName } from "../../shared/documentTexts";
import type { CompanyProfile, DocumentCustomization } from "../types";
/** Copy issuer data at creation; later profile edits never rewrite an existing proposal. */
export function companyDocumentSnapshot(
  company: CompanyProfile,
  template?: DocumentCustomization,
): Partial<DocumentCustomization> {
  return {
    companyName: issuerDisplayName(company),
    companyPhone: company.phone,
    companyEmail: company.email,
    companyRnc: company.rncOrId,
    companyFooterText: company.address,
    companyWebsite: company.website || "",
    companyInstagram: company.instagram || "",
    companySlogan: company.slogan || (
      template?.companySlogan !== DEFAULT_DOCUMENT_CUSTOMIZATION.companySlogan
        ? template?.companySlogan || ""
        : ""),
    coverLogoBase64: company.logoBase64 || "",
    // La cabecera es una banda de color: el logo para fondo oscuro si el membrete lo tiene (la marca de fábrica).
    headerLogoBase64: company.logoOnDarkBase64 || company.logoBase64 || "",
    webHeaderLogoBase64: company.logoBase64 || "",
    watermarkLogoBase64: company.watermarkLogoBase64 || "",
  };
}
