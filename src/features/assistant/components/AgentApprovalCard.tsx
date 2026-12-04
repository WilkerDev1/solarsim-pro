/**
 * 6. Aprobación humana pendiente (publicar el enlace, aplicar un escaneo, escrituras compartidas…), en todas las superficies:
 * UNA superficie con borde ámbar sutil, «Confirmación pendiente», el cronómetro REAL desde que se pidió (`createdAt` de la
 * cola) y hasta cuándo vale; dentro, la tarjeta de cambio en modo `framed` (sin caja anidada, sin estado ni pregunta
 * duplicados: el resumen exacto, los supuestos, los avisos y Rechazar / Confirmar en una fila). Confirmar sigue siendo una
 * decisión del usuario. Estilos en `aiStateAnimations.css`; estático con movimiento reducido.
 */
import React from 'react';
import { formatClock } from '../agentActivity';
import { useNow } from './AgentStates';

const timeOf = (iso: string) => new Date(iso).toLocaleTimeString('es-DO', { hour: '2-digit', minute: '2-digit' });

export interface AgentApprovalCardProps {
  /** Título de la acción pendiente (para el nombre accesible). */
  title: string;
  /** Cuándo se pidió la confirmación (ISO, `PendingAgentAction.createdAt`). */
  since?: string;
  /** Hasta cuándo vale (ISO). */
  validUntil?: string;
  children: React.ReactNode;
}

export function AgentApprovalCard({ title, since, validUntil, children }: AgentApprovalCardProps) {
  const started = since ? Date.parse(since) : NaN;
  const now = useNow(Number.isFinite(started));
  return (
    <section className="aia aia-agent-approval-card" aria-label={`Confirmación pendiente: ${title}`} data-approval="pending">
      <header className="aia-approval-head">
        <span className="aia-approval-dot" aria-hidden="true" />
        <span className="aia-approval-label">Confirmación pendiente</span>
        <span className="aia-approval-meta">
          {Number.isFinite(started) && (
            <span className="aia-timer aia-approval-timer" title="Tiempo desde que se pidió la confirmación">
              <span className="sr-only">Esperando desde hace </span>{formatClock(now - started)}
            </span>
          )}
          {validUntil && <span className="aia-approval-validity">Vale hasta {timeOf(validUntil)}</span>}
        </span>
      </header>
      {children}
    </section>
  );
}
