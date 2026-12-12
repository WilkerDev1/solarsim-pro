import React from 'react';
import { DocumentCustomization } from '../../types';
import { EditableText } from './editor/EditableText';
import { useDocumentEditor } from './editor/DocumentEditorContext';
import { footerAddressLines, useDocumentFont } from './footerAddress';

interface PDFFooterProps {
  pageNum: number;
  totalPages: number;
  customization?: DocumentCustomization;
}

export const PDFFooter: React.FC<PDFFooterProps> = ({
  pageNum,
  totalPages,
  customization,
}) => {
  const { resolve } = useDocumentEditor();
  const counter = (text: string) => text.replace('{page}', String(pageNum)).replace('{total}', String(totalPages));
  useDocumentFont();
  const lines = footerAddressLines(resolve('company.footer').text, counter(resolve('footer.pageCounter').text));
  const fits = lines.length === 1;
  return (
    <footer
      className="w-full px-10 border-t border-slate-200 flex justify-between items-center bg-slate-50 z-30 box-border shrink-0 mt-auto"
      style={{ height: '42px', minHeight: '42px', maxHeight: '42px' }}
    >
      <div
        className={`font-bold text-[10px] ${fits ? 'whitespace-nowrap' : 'min-w-0'}`}
        style={{ color: '#64748b' }}
      >
        {fits
          ? <EditableText k="company.footer" />
          : (
            <EditableText k="company.footer" className="block relative -top-0.5 leading-[1.3]">
              {() => lines.map((line, index) => <span key={index} data-footer-line className="block whitespace-nowrap">{line}</span>)}
            </EditableText>
          )}
      </div>
      <div
        className="font-bold text-[10px] shrink-0 ml-4 whitespace-nowrap"
        style={{ color: '#0f172a' }}
      >
        <EditableText k="footer.pageCounter">
          {counter}
        </EditableText>
      </div>
    </footer>
  );
};
