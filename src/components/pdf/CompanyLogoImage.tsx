import React from 'react';
import { useDocumentEditor } from './editor/DocumentEditorContext';

/** Logo del emisor; su texto alternativo es el mismo nombre que imprime el documento. */
export const CompanyLogoImage: React.FC<{ src?: string; className: string }> = ({ src, className }) => (
  <img src={src} alt={useDocumentEditor().resolve('company.name').text} className={className} />
);
