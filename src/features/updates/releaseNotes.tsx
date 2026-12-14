// Notas de la versión en la ventana de actualización. GitHub las entrega como Markdown (consulta manual de releases) o como
// HTML (electron-updater): ambas se llevan al subconjunto seguro de Markdown del chat (`parseChatMarkdown`), que produce
// datos y nunca HTML, y se pintan con títulos, listas y negritas en vez del texto en bruto.
import React from 'react';
import { parseChatMarkdown, type ChatInline } from '../assistant/chatMarkdown';

const ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', laquo: '«', raquo: '»' };
/** `null` si alguna referencia numérica no es un carácter Unicode (`String.fromCodePoint` lanzaría al pintar). */
const decode = (text: string): string | null => {
  let valid = true;
  const character = (code: number) => {
    if (code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)) return String.fromCodePoint(code);
    valid = false;
    return '';
  };
  const decoded = text
    .replace(/&#(\d+);/g, (_, code) => character(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => character(parseInt(code, 16)))
    .replace(/&([a-z]+);/gi, (match, name) => ENTITIES[name.toLowerCase()] ?? match);
  return valid ? decoded : null;
};

/** Notas en HTML → Markdown sencillo (títulos, listas, negritas, cursivas, código); cualquier otra etiqueta se descarta. Vacío si son inválidas. */
export function releaseNotesMarkdown(raw: string): string {
  const source = raw.replace(/\r\n?/g, '\n');
  if (!/<\/?(p|ul|ol|li|h[1-6]|strong|b|em|br|a|code|div)\b[^>]*>/i.test(source)) return source.trim();
  const text = source
    .replace(/<(script|style)\b[^]*?<\/\1>/gi, '')
    .replace(/\n+/g, ' ')
    .replace(/<h[1-6][^>]*>/gi, '\n\n## ').replace(/<\/h[1-6]>/gi, '\n\n')
    .replace(/<li[^>]*>/gi, '\n- ').replace(/<\/li>/gi, '')
    .replace(/<\/?(ul|ol)[^>]*>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div)>/gi, '\n\n')
    .replace(/<\/?(strong|b)\b[^>]*>/gi, '**').replace(/<\/?(em|i)\b[^>]*>/gi, '_').replace(/<\/?code[^>]*>/gi, '`')
    .replace(/<[^>]+>/g, '');
  const decoded = decode(text);
  if (decoded === null) return '';
  return decoded.split('\n').map((line) => line.replace(/[ \t]+/g, ' ').trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function Inlines({ inlines }: { inlines: ChatInline[] }) {
  return (
    <>
      {inlines.map((n, i) =>
        n.t === 'b' ? <strong key={i} className="font-semibold text-slate-900 dark:text-zinc-100">{n.v}</strong>
          : n.t === 'i' ? <em key={i}>{n.v}</em>
          : n.t === 'code' ? <code key={i} className="rounded bg-slate-200/70 px-1 font-mono text-[10px] dark:bg-zinc-800">{n.v}</code>
          : n.t === 'br' ? <br key={i} />
          : <React.Fragment key={i}>{n.v}</React.Fragment>)}
    </>
  );
}

/** Las notas con formato. `version` evita repetir el título «SolarSim Pro X.Y.Z» que ya muestra la ventana. */
export function ReleaseNotes({ notes, version }: { notes: string; version?: string }) {
  const blocks = parseChatMarkdown(releaseNotesMarkdown(notes));
  const first = blocks[0];
  const firstText = first?.type === 'h' ? first.inlines.map((n) => n.v).join('') : '';
  const body = firstText && version && firstText.includes(version) ? blocks.slice(1) : blocks;
  return (
    <div className="space-y-1.5 text-[11px] leading-relaxed" data-release-notes>
      {body.map((block, i) => {
        if (block.type === 'h') return <h5 key={i} className="pt-1.5 text-[11px] font-bold text-slate-900 first:pt-0 dark:text-zinc-100"><Inlines inlines={block.inlines} /></h5>;
        if (block.type === 'p') return <p key={i}><Inlines inlines={block.inlines} /></p>;
        const items = block.items.map((item, j) => <li key={j}><Inlines inlines={item} /></li>);
        return block.type === 'ul'
          ? <ul key={i} className="list-disc space-y-0.5 pl-4 marker:text-slate-400 dark:marker:text-zinc-500">{items}</ul>
          : <ol key={i} className="list-decimal space-y-0.5 pl-4">{items}</ol>;
      })}
    </div>
  );
}
