/**
 * Evidencia por fila de un documento escaneado (ficha técnica o lista de precios): la página y una cita corta de donde sale
 * el dato. Opcional: una salida que no la trae sigue siendo válida. El texto viene del documento (DATOS no confiables): se
 * limpia de caracteres de control y se acota, y nunca se interpreta.
 */
export interface ScanEvidence {
  /** Página del documento (desde 1). */
  sourcePage?: number;
  /** Cita corta, literal, del documento. */
  sourceText?: string;
}

export const SOURCE_TEXT_MAX = 160;

/** Texto de un documento como dato: sin caracteres de control ni saltos, espacios colapsados y longitud acotada. */
export function sanitizeScannedText(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').replace(/\s+/g, ' ').trim();
  if (!text) return undefined;
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

export function scanEvidence(raw: unknown): ScanEvidence {
  const row = (raw && typeof raw === 'object' ? raw : {}) as { sourcePage?: unknown; sourceText?: unknown };
  const page = typeof row.sourcePage === 'number' && Number.isInteger(row.sourcePage) && row.sourcePage >= 1 && row.sourcePage <= 5000 ? row.sourcePage : undefined;
  const text = sanitizeScannedText(row.sourceText, SOURCE_TEXT_MAX);
  return { ...(page !== undefined ? { sourcePage: page } : {}), ...(text ? { sourceText: text } : {}) };
}

/** Propiedades del esquema de respuesta (JSON Schema) para pedir la evidencia de cada fila. */
export const SCAN_EVIDENCE_SCHEMA = {
  sourcePage: { type: 'integer', description: 'Página del documento (desde 1) donde aparece esta fila. Omítela si no se puede saber.' },
  sourceText: { type: 'string', description: 'Cita corta y literal (máx. 160 caracteres) del texto del documento del que sale esta fila. Omítela si no hay texto legible.' },
} as const;
