import React, { useEffect, useId, useRef, useState } from 'react';
import { Check, ClipboardCopy, Download, MoreHorizontal, Settings, ShieldCheck } from 'lucide-react';

/**
 * Menú «Más opciones» de la cabecera del asistente (tres puntos): exportar la conversación con su registro de herramientas
 * (para depurar un caso concreto) o copiarlo. Botón con `aria-haspopup`; flechas recorren, Escape cierra y devuelve el foco.
 * A pantalla completa (shell móvil, `compact`) reúne además lo que en escritorio va suelto en el panel: los ajustes de IA y
 * «Contexto y privacidad», que se despliega dentro del menú.
 */
export function AssistantMenu({ disabled, onExport, onCopy, compact }: {
  disabled: boolean; onExport: () => void; onCopy: () => Promise<void> | void;
  compact?: { onOpenSettings: () => void; privacy: React.ReactNode };
}) {
  const [open, setOpen] = useState(false);
  const [privacyOpen, setPrivacyOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const menuId = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const items = useRef<(HTMLButtonElement | null)[]>([]);
  useEffect(() => {
    if (!open) { setPrivacyOpen(false); return undefined; }
    items.current.find((item) => item && !item.disabled)?.focus();
    const onPointer = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', onPointer);
    return () => document.removeEventListener('pointerdown', onPointer);
  }, [open]);
  useEffect(() => {
    if (!copied) return undefined;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  const close = (refocus = true) => { setOpen(false); if (refocus) trigger.current?.focus(); };
  const onMenuKey = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const list = items.current.filter((item): item is HTMLButtonElement => !!item && !item.disabled);
    const index = list.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
    else if (event.key === 'ArrowDown') { event.preventDefault(); list[(index + 1) % list.length]?.focus(); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); list[(index - 1 + list.length) % list.length]?.focus(); }
    else if (event.key === 'Tab') close(false);
  };
  return (
    <div className="assistant-menu" ref={root}>
      <button ref={trigger} type="button" className="assistant-icon" title="Más opciones" aria-label="Más opciones" aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((value) => !value)}>
        <MoreHorizontal size={compact ? 20 : 16} />
      </button>
      {open && (
        <div className="assistant-menu-list" role="menu" id={menuId} aria-label="Más opciones del asistente" onKeyDown={onMenuKey}>
          <button ref={(el) => { items.current[0] = el; }} type="button" role="menuitem" disabled={disabled} onClick={() => { close(false); onExport(); }}>
            <Download size={14} aria-hidden />
            <span>Exportar chat con registro<small>Archivo .md con herramientas, errores y decisiones</small></span>
          </button>
          <button ref={(el) => { items.current[1] = el; }} type="button" role="menuitem" disabled={disabled}
            onClick={async () => { try { await onCopy(); setCopied(true); } catch { /* portapapeles no disponible */ } }}>
            {copied ? <Check size={14} aria-hidden /> : <ClipboardCopy size={14} aria-hidden />}
            <span>{copied ? 'Copiado' : 'Copiar registro'}</span>
          </button>
          {compact && (
            <>
              <button ref={(el) => { items.current[2] = el; }} type="button" role="menuitem" onClick={() => { close(false); compact.onOpenSettings(); }}>
                <Settings size={14} aria-hidden />
                <span>Ajustes de IA</span>
              </button>
              <button ref={(el) => { items.current[3] = el; }} type="button" role="menuitem" aria-expanded={privacyOpen} aria-controls={privacyOpen ? `${menuId}-privacy` : undefined}
                onClick={() => setPrivacyOpen((value) => !value)}>
                <ShieldCheck size={14} aria-hidden />
                <span>Contexto y privacidad</span>
              </button>
              {privacyOpen && <p className="assistant-menu-note" id={`${menuId}-privacy`} role="status">{compact.privacy}</p>}
            </>
          )}
          {disabled && !compact && <p className="assistant-menu-note">Aún no hay conversación que exportar.</p>}
        </div>
      )}
    </div>
  );
}
