/**
 * Piezas comunes de las tarjetas del asistente (móvil, panel web y Electron): la píldora de estado real («Listo»,
 * «Parcial», «Borrador», «Aplicado»…) y la fila compacta de métricas con cifras tabulares. Estilos en `agentPanels.css`.
 */
import React from 'react';

export type CardTone = 'ok' | 'warn' | 'live' | 'neutral' | 'error';

export function CardPill({ tone, children }: { tone: CardTone; children: React.ReactNode }) {
  return <span className="ai-card-pill" data-tone={tone}><i aria-hidden="true" />{children}</span>;
}

export function CardMetrics({ items }: { items: readonly { label: string; value: string }[] }) {
  if (!items.length) return null;
  return (
    <dl className="ai-metrics">
      {items.map((item) => <div key={item.label}><dd>{item.value}</dd><dt>{item.label}</dt></div>)}
    </dl>
  );
}
