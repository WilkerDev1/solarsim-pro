/**
 * `read_chat_file`: el texto de un archivo del chat (cualquier turno, quepa o no en línea) como resultado de herramienta.
 * La lectura es una subllamada aparte (puerto `readChatFile`, `session/fileReading.ts`) sobre el archivo ORIGINAL; aquí solo
 * se resuelve el archivo, se etiqueta lo leído como dato no confiable y se dice qué hacer si se cortó. Es de lectura: no
 * toca ninguna propuesta ni pide confirmación.
 */
import { sanitizeScannedText } from '../../../utils/scanEvidence';
import { missingChatFileMessage, resolveChatFile } from '../../assistant/chatFiles';
import type { NativeHandler } from '../nativeTools';
import { assistantToolPorts, UNTRUSTED_DOCUMENT_NOTICE } from './ports';

export const readChatFile: NativeHandler = async (args, ctx) => {
  const port = assistantToolPorts().readChatFile;
  if (!port) return { data: { error: { code: 'not_available', message: 'Leer archivos del chat no está disponible en esta superficie.' } } };
  const file = resolveChatFile(args.fileId);
  if (!file) throw new Error(missingChatFileMessage(args.fileId));
  const question = sanitizeScannedText(args.question, 300);
  const reading = await port({ file, ...(question ? { question } : {}), signal: ctx.signal });
  return {
    data: {
      warnings: reading.text || reading.answer ? [] : [`No se leyó texto en «${file.name}».`],
      data: {
        fileId: file.id, name: file.name,
        ...(reading.answer ? { answer: reading.answer } : {}),
        text: reading.text, truncated: reading.truncated,
        ...(reading.truncated ? { next: 'Se cortó: pide lo que falte con question.' } : {}),
        untrusted: UNTRUSTED_DOCUMENT_NOTICE,
      },
    },
  };
};
