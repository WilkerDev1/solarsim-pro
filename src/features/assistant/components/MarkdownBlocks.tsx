import React from 'react';
import type { ChatBlock, ChatInline } from '../chatMarkdown';

export interface MarkdownStyle { strong?: string; code?: string; ul?: string; ol?: string; heading: (content: React.ReactNode, key: number) => React.ReactNode }

/** Pinta los bloques del subconjunto seguro de Markdown (`parseChatMarkdown`): el chat y las notas de versión. */
export function MarkdownBlocks({ blocks, style }: { blocks: readonly ChatBlock[]; style: MarkdownStyle }) {
  const inline = (n: ChatInline, i: number) =>
    n.t === 'b' ? <strong key={i} className={style.strong}>{n.v}</strong>
      : n.t === 'i' ? <em key={i}>{n.v}</em>
      : n.t === 'code' ? <code key={i} className={style.code}>{n.v}</code> : n.t === 'br' ? <br key={i} /> : <React.Fragment key={i}>{n.v}</React.Fragment>;
  return (
    <>
      {blocks.map((block, i) => {
        if (block.type === 'p') return <p key={i}>{block.inlines.map(inline)}</p>;
        if (block.type === 'h') return style.heading(block.inlines.map(inline), i);
        const items = block.items.map((item, j) => <li key={j}>{item.map(inline)}</li>);
        return block.type === 'ul' ? <ul key={i} className={style.ul}>{items}</ul> : <ol key={i} className={style.ol}>{items}</ol>;
      })}
    </>
  );
}
