import React, { useEffect, useState } from 'react';
import { AlertTriangle, Check, Copy, FileText, Pencil, RotateCcw, Settings, Sparkles } from 'lucide-react';
import { parseChatMarkdown } from '../chatMarkdown';
import { isMissingKeyError, type ErrorGuide } from '../chatUi';
import { MarkdownBlocks, type MarkdownStyle } from './MarkdownBlocks';

const STYLE: MarkdownStyle = { heading: (content, key) => <p key={key} className="assistant-message-heading"><strong>{content}</strong></p> };

/** Fichas compactas de adjuntos enviados con un turno (sólo nombres; los archivos no se muestran aquí). */
export function ChatFileChips({ names }: { names: readonly string[] }) {
  if (!names.length) return null;
  return (
    <ul className="assistant-sent-files" aria-label="Archivos enviados">
      {names.map((name, i) => (<li key={`${name}-${i}`} title={name}><FileText size={13} aria-hidden /><span>{name}</span></li>))}
    </ul>
  );
}

function CopyButton({ onCopy }: { onCopy: () => void | Promise<void> }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <button type="button" className="chat-msg-action" aria-label="Copiar respuesta" title="Copiar"
      onClick={async () => { try { await onCopy(); setCopied(true); } catch { /* el portapapeles puede no estar disponible */ } }}>
      {copied ? <Check size={14} aria-hidden /> : <Copy size={14} aria-hidden />}
      <span className="sr-only" aria-live="polite">{copied ? 'Copiado' : ''}</span>
    </button>
  );
}

interface Props {
  role: 'user' | 'assistant';
  text: string;
  children?: React.ReactNode;
  files?: readonly string[];
  variant?: 'error';
  /** Nota de trabajo del turno en curso (atenuada): la respuesta final la sustituye. */
  progress?: boolean;
  /** Acciones del turno (sólo se muestran las que el contenedor ofrece). */
  onCopy?: () => void | Promise<void>;
  onRetry?: () => void;
  onReuse?: () => void;
  onOpenSettings?: () => void;
  /** Error de acceso a la IA con salida propia (sesión o clave de la organización). */
  guide?: ErrorGuide;
  onSignIn?: () => void;
}

/**
 * User turns are plain-text bubbles aligned right; assistant prose renders a safe markdown subset
 * (no HTML, no links) under a one-line identity (avatar + author), with a row of turn actions.
 */
export function ChatMessage({ role, text, children, files, variant, progress, onCopy, onRetry, onReuse, onOpenSettings, guide, onSignIn }: Props) {
  if (role === 'user')
    return (
      <article className="assistant-message assistant-message-user">
        <h4 className="sr-only">Tú</h4>
        {files?.length ? <ChatFileChips names={files} /> : null}
        <div className="assistant-message-text">{text}</div>
        {children}
        {onReuse && (
          <div className="chat-msg-actions" role="toolbar" aria-label="Acciones del mensaje">
            <button type="button" className="chat-msg-action" aria-label="Volver a escribir este mensaje" title="Volver a escribir" onClick={onReuse}><Pencil size={14} aria-hidden /></button>
          </div>
        )}
      </article>
    );
  const error = variant === 'error';
  const missingKey = error && !guide && isMissingKeyError(text);
  const settings = (missingKey || guide?.action === 'settings') && onOpenSettings;
  const signIn = guide?.action === 'sign_in' && onSignIn;
  return (
    <article className={`assistant-message assistant-message-assistant${error ? ' assistant-message-error' : ''}`}>
      <h4 className="sr-only">Asistente</h4>
      <div className="assistant-message-author" aria-hidden>
        <span className="assistant-avatar">{error ? <AlertTriangle size={12} /> : <Sparkles size={12} />}</span>
        <span>SolarSim IA</span>
        {error && <span className="assistant-message-tag">No se completó</span>}
      </div>
      <div className="assistant-message-text" data-progress={progress || undefined}>
        {error ? (
          <>
            <p><strong>{guide ? guide.title : missingKey ? 'Falta la clave de Gemini.' : 'No pude completar la respuesta.'}</strong> {guide ? guide.text : missingKey ? 'Configúrala en Ajustes de IA y vuelve a intentarlo.' : 'Tu mensaje y el borrador se conservan.'}</p>
            {!guide && <details className="chat-error-details"><summary>Detalles técnicos</summary><p>{text}</p></details>}
          </>
        ) : <MarkdownBlocks blocks={parseChatMarkdown(text)} style={STYLE} />}
      </div>
      {children}
      {error ? (
        (onRetry || settings || signIn) && (
          <div className="chat-error-actions">
            {signIn && <button type="button" className="chat-error-primary" onClick={signIn}>Iniciar sesión</button>}
            {settings && <button type="button" className="chat-error-primary" onClick={settings}><Settings size={14} aria-hidden />Abrir ajustes de IA</button>}
            {onRetry && <button type="button" className={settings || signIn ? 'chat-error-secondary' : 'chat-error-primary'} onClick={onRetry}><RotateCcw size={14} aria-hidden />Reintentar</button>}
          </div>
        )
      ) : (onCopy || onRetry) && (
        <div className="chat-msg-actions" role="toolbar" aria-label="Acciones del mensaje">
          {onCopy && <CopyButton onCopy={onCopy} />}
          {onRetry && <button type="button" className="chat-msg-action" aria-label="Reintentar" title="Reintentar" onClick={onRetry}><RotateCcw size={14} aria-hidden /></button>}
        </div>
      )}
    </article>
  );
}
