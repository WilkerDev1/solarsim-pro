// «Agregar equipo» del catálogo: un solo botón con un menú de dos caminos (escribir los datos a mano o leerlos de la
// ficha técnica con IA). Teclado: Enter/Espacio abre, flechas recorren, Escape cierra y devuelve el foco al botón.
import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, FileText, PencilLine, Plus } from 'lucide-react';

export function AddEquipmentMenu({ disabled, onManual, onDatasheet, initiallyOpen = false }: {
  disabled: boolean;
  onManual: () => void;
  onDatasheet: () => void;
  /** Solo para pruebas de marcado. */
  initiallyOpen?: boolean;
}) {
  const [open, setOpen] = useState(initiallyOpen);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const items = useRef<(HTMLButtonElement | null)[]>([]);
  useEffect(() => {
    if (!open) return;
    items.current[0]?.focus();
    const outside = (event: MouseEvent) => {
      if (root.current && !root.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', outside);
    return () => document.removeEventListener('mousedown', outside);
  }, [open]);
  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };
  const choose = (action: () => void) => {
    setOpen(false);
    action();
  };
  const options = [
    { label: 'Manual', hint: 'Escribe los datos del equipo y, si quieres, sus precios.', icon: PencilLine, action: onManual },
    { label: 'Desde ficha técnica (IA)', hint: 'Sube el PDF del fabricante y revisa los datos que se leen.', icon: FileText, action: onDatasheet },
  ];
  return (
    <div className="relative" ref={root}>
      <button
        ref={trigger}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen((value) => !value)}
        className="inline-flex items-center gap-2 rounded-lg bg-emerald-700 px-3 py-2 text-sm font-semibold text-white hover:bg-emerald-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-2 disabled:opacity-50"
      >
        <Plus size={16} />
        Agregar equipo
        <ChevronDown size={15} aria-hidden="true" />
      </button>
      {open && (
        <div
          role="menu"
          aria-label="Agregar equipo"
          className="absolute right-0 z-30 mt-2 w-72 rounded-xl border border-slate-200 bg-white p-1.5 shadow-lg dark:border-[#363b43] dark:bg-[#1c1f23]"
          onKeyDown={(event) => {
            const index = items.current.indexOf(document.activeElement as HTMLButtonElement);
            if (event.key === 'Escape') {
              event.preventDefault();
              close();
            } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              const next = (index + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
              items.current[next]?.focus();
            } else if (event.key === 'Tab') setOpen(false);
          }}
        >
          {options.map((option, index) => (
            <button
              key={option.label}
              ref={(element) => {
                items.current[index] = element;
              }}
              type="button"
              role="menuitem"
              onClick={() => choose(option.action)}
              className="flex w-full items-start gap-3 rounded-lg px-3 py-2.5 text-left hover:bg-slate-50 focus-visible:bg-emerald-50 focus-visible:outline-none dark:hover:bg-zinc-800 dark:focus-visible:bg-emerald-950"
            >
              <option.icon size={17} className="mt-0.5 shrink-0 text-emerald-700 dark:text-emerald-300" aria-hidden="true" />
              <span>
                <span className="block text-sm font-semibold text-slate-900 dark:text-zinc-100">{option.label}</span>
                <span className="block text-xs text-slate-600 dark:text-zinc-400">{option.hint}</span>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
