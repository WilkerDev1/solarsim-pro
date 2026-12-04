import type { AttachedPDFDocument } from '../types';

/** Server asset behind an annex: automatic annexes store it; older catalog annexes kept it as their source key. */
export function annexAssetId(attachment: AttachedPDFDocument): string | undefined {
  if (attachment.assetId) return attachment.assetId;
  const key = attachment.sourceDatasheetKey;
  return key && !/^https?:/i.test(key) ? key : undefined;
}
