import { useEffect, useId, useRef, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { X } from 'lucide-react';

interface AccountDialogProps {
  title: string;
  icon?: ReactNode;
  children: ReactNode;
  footer: ReactNode;
  /** Pide cerrar (×, Escape, gesto de volver): quien lo abre decide si antes pregunta. */
  onClose: () => void;
  /** Con un envío en marcha no se puede cerrar: se perdería su resultado. */
  busy?: boolean;
  /** Con él, el contenido es un formulario y, en el móvil, ocupa la pantalla. */
  onSubmit?: () => void;
  /** A dónde vuelve el foco; si ya no está en la página, al encabezado de la lista. */
  returnFocus: () => HTMLElement | null;
}

/** Diálogo modal de cuentas. Vive dentro de `.company-center` (tokens y botones) y el navegador lo sube a la capa superior. */
export function AccountDialog({ title, icon, children, footer, onClose, busy, onSubmit, returnFocus }: AccountDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const closing = useRef(false);
  const titleId = useId();

  useEffect(() => {
    const element = dialog.current;
    closing.current = false;
    if (element && !element.open) element.showModal?.();
    element?.querySelector<HTMLElement>('[data-autofocus]')?.focus();
    return () => {
      closing.current = true;
      if (element?.open) element.close();
      returnFocus()?.focus();
    };
  }, []);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    onClose();
  };
  const body = (
    <>
      <div className="ac-dialog-head">
        {icon}
        <h2 id={titleId}>{title}</h2>
        <button type="button" className="ac-icon-button" aria-label="Cerrar" disabled={busy} onClick={onClose}><X size={18} aria-hidden="true" /></button>
      </div>
      <div className="ac-dialog-body">{children}</div>
      <div className="ac-dialog-foot">{footer}</div>
    </>
  );
  return (
    <dialog
      ref={dialog}
      className="ac-dialog"
      aria-labelledby={titleId}
      data-form={onSubmit ? '' : undefined}
      onKeyDown={onKeyDown}
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      // Un segundo gesto de volver puede cerrarlo sin preguntar: se reabre y se pregunta, para no perder lo que enseña.
      onClose={() => { if (!closing.current) { dialog.current?.showModal(); onClose(); } }}
    >
      {onSubmit ? <form noValidate onSubmit={(event: FormEvent) => { event.preventDefault(); onSubmit(); }}>{body}</form> : body}
    </dialog>
  );
}

/** Etiqueta, control y error enlazados (`aria-describedby`). */
export function AccountField({ id, label, optional, hint, error, children }: {
  id: string; label: string; optional?: boolean; hint?: string; error?: string;
  children: (props: { id: string; 'aria-invalid'?: true; 'aria-describedby'?: string }) => ReactNode;
}) {
  const note = error || hint;
  return (
    <div className="cb-field">
      <div className="cb-label"><label htmlFor={id}>{label}{optional && <span className="cb-optional"> (opcional)</span>}</label></div>
      {children({ id, ...(error ? { 'aria-invalid': true as const } : {}), ...(note ? { 'aria-describedby': `${id}-note` } : {}) })}
      {note && <p id={`${id}-note`} className={error ? 'cb-message cb-message-error' : 'cb-message'} role={error ? 'alert' : undefined}>{note}</p>}
    </div>
  );
}

/** Lleva el foco al primer campo con error, ya pintado. */
export const focusField = (id: string) => { requestAnimationFrame(() => document.getElementById(id)?.focus()); };
