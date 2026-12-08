/** Nombres de archivo de las descargas: se conserva lo que el usuario escribió y solo se quita lo que un sistema no admite. */

/** Los sistemas de archivos de Linux admiten 255 bytes; con margen para « (1)» y la extensión. */
const MAX_BASE_BYTES = 180;
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;

function clipBytes(text: string, max: number): string {
  let bytes = 0;
  let out = '';
  for (const char of text) {
    const code = char.codePointAt(0)!;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    if (bytes > max) break;
    out += char;
  }
  return out;
}

/** Base saneada (sin extensión): espacios, acentos y ñ intactos (NFC). Puede quedar vacía. */
export function safeFileBase(name: string): string {
  const clean = name
    .normalize('NFC')
    // Marcas invisibles y de dirección: no se ven y pueden disfrazar la extensión.
    .replace(/[​-‏‪-‮⁠-⁩﻿]/g, '')
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/[\\/:|]/g, '-')
    .replace(/[*?"<>]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^[. ]+/, '');
  const base = clipBytes(clean, MAX_BASE_BYTES).replace(/[. ]+$/, '');
  return WINDOWS_RESERVED.test(base) ? `_${base}` : base;
}

/** `<nombre>.<extensión>` válido en Windows, macOS y Linux. */
export const safeFileName = (name: string, extension: string, fallback = 'documento'): string => `${safeFileBase(name) || fallback}.${extension}`;
