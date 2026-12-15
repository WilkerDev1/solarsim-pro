import React from 'react';
import { Copy } from 'lucide-react';

export const mcpButton = 'flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800';

/** Bloque de configuración para un cliente MCP (local o remoto), con su botón de copiar. */
export const McpSnippet: React.FC<{ title: string; hint: string; code: string; onCopy: (text: string) => void }> = ({ title, hint, code, onCopy }) => (
  <div className="rounded-lg border border-slate-200 p-4 dark:border-zinc-800">
    <div className="flex items-start justify-between gap-3">
      <div><h5 className="text-sm font-medium text-slate-900 dark:text-white">{title}</h5><p className="mt-0.5 text-xs text-slate-500 dark:text-zinc-400">{hint}</p></div>
      <button type="button" onClick={() => onCopy(code)} className={mcpButton}><Copy className="h-3.5 w-3.5" />Copiar</button>
    </div>
    <pre className="mt-3 overflow-x-auto rounded-md bg-slate-100 p-3 text-xs text-slate-800 dark:bg-zinc-950 dark:text-zinc-200"><code>{code}</code></pre>
  </div>
);
