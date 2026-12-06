/**
 * Piezas comunes de las tarjetas del asistente (móvil, panel web y Electron): una sola superficie limpia con cabecera de
 * icono pequeño + título + chip de estado real («Listo», «Parcial», «Borrador», «Aplicado»…). Sin mini-paneles de KPIs ni
 * cajas anidadas: las cifras van en una línea compacta o en filas separadas por una línea fina. Estilos en `agentPanels.css`.
 */
import React from 'react';
import type { LucideIcon } from 'lucide-react';

export type CardTone = 'ok' | 'warn' | 'live' | 'neutral' | 'error';

export function CardPill({ tone, children }: { tone: CardTone; children: React.ReactNode }) {
  return <span className="ai-card-pill" data-tone={tone}><i aria-hidden="true" />{children}</span>;
}

/** Cabecera de tarjeta: icono, título (sin subtítulos narrativos) y chip opcional. */
export function CardHead({ icon: Icon, title, chip }: { icon: LucideIcon; title: React.ReactNode; chip?: readonly [string, CardTone] }) {
  return (
    <header className="ai-card-head">
      <span className="ai-card-icon" aria-hidden="true"><Icon size={15} strokeWidth={2.2} /></span>
      <h3 className="ai-card-title">{title}</h3>
      {chip && <CardPill tone={chip[1]}>{chip[0]}</CardPill>}
    </header>
  );
}

/** Filas «etiqueta → valor» separadas por una línea fina (nunca baldosas de métricas). */
export function CardRows({ items }: { items: readonly { label: string; value: string }[] }) {
  if (!items.length) return null;
  return (
    <dl className="ai-card-rows">
      {items.map((item) => <div key={item.label}><dt>{item.label}</dt><dd>{item.value}</dd></div>)}
    </dl>
  );
}
