import React, { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Check, FileText, Mic, Paperclip, Sparkles, Square, X } from 'lucide-react';
import { formatVoiceTime } from '../voice/wav';
import { pastedFiles, pasteLooksLikeFilePaths } from '../clipboardPaste';
import { createStopLatch, composerDropEffect, composerKeyAction, leavesContainer, shouldRefocusComposer, useAutoGrow } from '../chatUi';
import { clipboardFileReader } from '../../../platform/runtime';

export interface ComposerAttachment { key: string; name: string; onRemove: () => void }

/** Nota de voz del compositor: sin ella (función apagada o sin micrófono) no hay botón. */
export interface ComposerVoice {
  recording: boolean;
  transcribing: boolean;
  seconds: number;
  maxSeconds: number;
  /** Motivo por el que no se puede grabar ahora (sin clave…). */
  disabledReason?: string;
  onStart: () => void;
  onStop: () => void;
  onCancel: () => void;
}

interface ComposerProps {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
  onPickFiles: (files: File[]) => void;
  busy: boolean;
  canSend: boolean;
  /** Motivo visible cuando no se puede enviar (sin clave, sin texto…). */
  disabledReason?: string;
  attachments: readonly ComposerAttachment[];
  placeholder: string;
  accept: string;
  attachDisabled?: boolean;
  inputRef?: React.RefObject<HTMLTextAreaElement>;
  maxLength?: number;
  /** Contenido bajo el compositor (privacidad, límites). */
  footer?: React.ReactNode;
  /** Avisos sobre el compositor (errores, ajustes pendientes). */
  notices?: React.ReactNode;
  /** Recibe una función que abre el selector de archivos (para acciones fuera del compositor, como «Adjuntar factura»). */
  pickerRef?: React.MutableRefObject<(() => void) | null>;
  /** Tecla Intro del teclado virtual (el shell móvil pide «enviar»). */
  enterKeyHint?: 'send' | 'enter';
  voice?: ComposerVoice;
}

/** Compositor tipo chat: fichas de adjuntos dentro, área que crece, adjuntar como icono y enviar circular. */
export function ChatComposer(props: ComposerProps) {
  const own = useRef<HTMLTextAreaElement>(null);
  const input = props.inputRef || own;
  const files = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  useAutoGrow(input, props.value);
  const { pickerRef } = props;
  // Escribir mientras trabaja (F5b): con `busy` el campo y los adjuntos siguen disponibles; Enviar deja el mensaje en cola
  // (lo entrega la sesión al terminar el paso en curso) y Detener es un botón aparte. Esc nunca detiene el turno.
  useEffect(() => {
    if (!pickerRef) return;
    pickerRef.current = () => { if (!props.attachDisabled) files.current?.click(); };
    return () => { pickerRef.current = null; };
  }, [pickerRef, props.attachDisabled]);
  // Al terminar una respuesta (busy: true → false) el foco vuelve al campo si no quedó en otro control.
  // El montaje no enfoca: de eso se ocupa quien abre el panel.
  const wasBusy = useRef(props.busy);
  useEffect(() => {
    const previous = wasBusy.current;
    wasBusy.current = props.busy;
    if (!shouldRefocusComposer(previous, props.busy)) return;
    const active = document.activeElement;
    if (!active || active === document.body || active === input.current) input.current?.focus({ preventScroll: true });
  }, [props.busy, input]);
  const hintId = `${props.id}-hint`;
  const stopLatch = useRef(createStopLatch());
  const stop = () => { stopLatch.current.stop(); props.onCancel(); };
  const submit = () => { if (props.canSend && !stopLatch.current.blocks()) props.onSubmit(); };
  return (
    <form
      className="chat-composer"
      onSubmit={(e) => { e.preventDefault(); submit(); }}
      // Siempre se consume arrastrar/soltar: en Electron un archivo soltado sin preventDefault navega la ventana.
      onDragOver={(e) => {
        e.preventDefault();
        const effect = composerDropEffect({ attachDisabled: props.attachDisabled });
        e.dataTransfer.dropEffect = effect;
        setDragging(effect === 'copy');
      }}
      onDragLeave={(e) => { if (leavesContainer(e.currentTarget, e.relatedTarget as Node | null)) setDragging(false); }}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        if (composerDropEffect({ attachDisabled: props.attachDisabled }) === 'copy' && e.dataTransfer.files.length) props.onPickFiles(Array.from(e.dataTransfer.files));
      }}
    >
      {props.notices}
      <div className="chat-composer-box" data-dragging={dragging || undefined} data-busy={props.busy || undefined}>
        {props.attachments.length > 0 && (
          <ul className="chat-composer-chips" aria-label="Archivos adjuntos">
            {props.attachments.map((a) => (
              <li key={a.key} title={a.name}>
                <FileText size={14} aria-hidden />
                <span>{a.name}</span>
                <button type="button" aria-label={`Quitar ${a.name}`} onClick={a.onRemove}><X size={13} /></button>
              </li>
            ))}
          </ul>
        )}
        <label className="sr-only" htmlFor={props.id}>{props.label}</label>
        <textarea
          id={props.id}
          ref={input}
          rows={1}
          value={props.value}
          maxLength={props.maxLength ?? 12000}
          // Durante la respuesta el campo sigue editable y conserva el foco: lo escrito se encola.
          aria-busy={props.busy || undefined}
          placeholder={props.placeholder}
          aria-describedby={hintId}
          enterKeyHint={props.enterKeyHint}
          onChange={(e) => props.onChange(e.target.value)}
          // Pegar archivos: una captura o un archivo que el navegador entrega se adjunta; los copiados en el gestor de archivos
          // (en Linux llegan como rutas) los lee el proceso principal de Electron. Un texto normal se pega como siempre.
          onPaste={(e) => {
            if (props.attachDisabled) return;
            const pasted = pastedFiles(e.clipboardData);
            if (pasted.length) { e.preventDefault(); props.onPickFiles(pasted); return; }
            const readClipboard = clipboardFileReader();
            if (!readClipboard || !pasteLooksLikeFilePaths(e.clipboardData)) return;
            e.preventDefault();
            void readClipboard().then((list) => {
              if (list.length) props.onPickFiles(list.map((f) => new File([f.bytes as BlobPart], f.name)));
            }).catch(() => undefined);
          }}
          onKeyDown={(e) => {
            if (composerKeyAction({ key: e.key, shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey, isComposing: e.nativeEvent.isComposing }) === 'send') {
              e.preventDefault();
              submit();
            }
          }}
        />
        <div className="chat-composer-row">
          <input ref={files} type="file" multiple accept={props.accept} hidden onChange={(e) => { props.onPickFiles(Array.from(e.target.files || [])); e.target.value = ''; }} />
          <button type="button" className="chat-icon-button" aria-label="Adjuntar archivos" title="Adjuntar PDF o imagen" disabled={props.attachDisabled} onClick={() => files.current?.click()}>
            <Paperclip size={18} />
          </button>
          {props.voice && !props.voice.recording && (
            <button type="button" className="chat-icon-button" aria-label="Grabar nota de voz" disabled={props.voice.transcribing || !!props.voice.disabledReason}
              title={props.voice.disabledReason || 'Grabar nota de voz (se transcribe y queda en el mensaje)'} onClick={props.voice.onStart}>
              <Mic size={18} />
            </button>
          )}
          {props.voice?.recording && (
            // Grabando: cronómetro, descartar y terminar. Terminar transcribe la nota; no detiene el turno del asistente.
            <span className="chat-voice-recording" role="status" aria-live="off">
              <i aria-hidden />
              <span aria-label={`Grabando, ${Math.floor(props.voice.seconds)} segundos`}>{formatVoiceTime(props.voice.seconds)}</span>
              <small aria-hidden>/ {formatVoiceTime(props.voice.maxSeconds)}</small>
              <button type="button" className="chat-icon-button" aria-label="Descartar nota de voz" title="Descartar" onClick={props.voice.onCancel}><X size={16} /></button>
              <button type="button" className="chat-voice-done" aria-label="Terminar y transcribir" title="Terminar y transcribir" onClick={props.voice.onStop}><Check size={16} strokeWidth={2.5} /></button>
            </span>
          )}
          {props.voice?.transcribing && <span className="chat-voice-transcribing" role="status"><span className="chat-step-spinner" aria-hidden />Transcribiendo…</span>}
          <span className="chat-composer-hint" id={hintId}>
            {!props.busy && !props.canSend && props.disabledReason && <span className="sr-only">{props.disabledReason}</span>}
            {props.busy
              ? <span className="chat-composer-hint-busy">{props.value.trim() ? 'Enter lo deja en cola' : null}</span>
              : props.value.trim() ? <span className="chat-composer-hint-keys">Enter envía · Shift+Enter salta línea</span> : null}
          </span>
          {props.busy && (
            // Detener es un botón aparte del envío (`key` distinto: son elementos DOM diferentes, así el clic de Detener no se convierte en envío).
            <button key="stop" type="button" className="chat-send chat-stop" aria-label="Detener" title="Detener (cerrar el panel no detiene)" onClick={stop}>
              <Square size={14} fill="currentColor" />
            </button>
          )}
          {props.busy ? (
            <button key="queue" type="submit" className="chat-send" aria-label="Enviar al terminar el paso" title="Se entrega al terminar el paso en curso" disabled={!props.canSend}>
              <ArrowUp size={18} strokeWidth={2.5} />
            </button>
          ) : (
            <button key="send" type="submit" className="chat-send" aria-label="Enviar mensaje" title="Enviar (Enter)" disabled={!props.canSend}>
              <ArrowUp size={18} strokeWidth={2.5} />
            </button>
          )}
        </div>
      </div>
      {props.footer}
    </form>
  );
}

/** «Pensando»: puntos animados, texto de estado y pasos de herramienta cuando existen. */
export function ChatThinking({ label, detail, steps = [], elapsed }: { label: string; detail?: string; steps?: readonly string[]; elapsed?: number }) {
  return (
    <div className="chat-thinking" role="status" aria-live="polite">
      <span className="assistant-avatar" aria-hidden><Sparkles size={14} /></span>
      <div>
        <p className="chat-thinking-label">
          <span className="chat-dots" aria-hidden><i /><i /><i /></span>
          {label}
          {elapsed !== undefined && elapsed >= 3 && <span className="chat-thinking-time" aria-hidden="true"> · {elapsed} s</span>}
        </p>
        {steps.length > 0 && (
          <ol className="chat-steps" aria-label="Pasos">
            {steps.map((step, i) => (
              <li key={`${step}-${i}`} data-state={i === steps.length - 1 ? 'active' : 'done'}>
                {i === steps.length - 1 ? <span className="chat-step-spinner" aria-hidden /> : <Check size={13} aria-hidden />}
                {step}
              </li>
            ))}
          </ol>
        )}
        {detail && <p className="chat-thinking-detail">{detail}</p>}
      </div>
    </div>
  );
}

/** Estado vacío con sugerencias: pulsar una rellena el mensaje (no lo envía) para que se pueda ajustar. */
export function ChatSuggestions({ title, description, items, onPick, action, notice }: {
  title: string; description?: string; items: readonly string[]; onPick: (text: string) => void;
  /** Acción real (p. ej. adjuntar factura) mostrada antes de las sugerencias de texto. */
  action?: { label: string; icon?: React.ReactNode; onClick: () => void };
  /** Sustituye a las sugerencias cuando falta configuración (sin clave). */
  notice?: React.ReactNode;
}) {
  return (
    <div className="chat-empty">
      <span className="chat-empty-mark" aria-hidden><Sparkles size={20} /></span>
      <h3>{title}</h3>
      {description && <p>{description}</p>}
      {notice}
      {(action || items.length > 0) && (
        <ul className="chat-suggestions" aria-label="Sugerencias">
          {action && <li><button type="button" className="chat-suggestion-action" onClick={action.onClick}>{action.icon}{action.label}</button></li>}
          {items.map((item) => (
            <li key={item}><button type="button" onClick={() => onPick(item)}>{item}</button></li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function ScrollToLatest({ visible, onClick }: { visible: boolean; onClick: () => void }) {
  if (!visible) return null;
  return (
    <button type="button" className="chat-scroll-latest" onClick={onClick}>
      <ArrowDown size={14} aria-hidden />Ir al final
    </button>
  );
}
