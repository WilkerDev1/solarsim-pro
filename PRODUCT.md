# SolarSim Pro — contexto de producto

Plataforma de Electsun (escritorio Electron y web) para diseñar y cotizar instalaciones fotovoltaicas en República Dominicana. Ingenieros y consultores trabajan con proyectos, catálogo, cálculo energético/financiero y propuestas PDF/web; organizaciones administran acceso y políticas. El trabajo local debe conservarse sin conexión.

## Alcance visual autorizado

Refinar el menú principal, dock y centro de Ajustes con una apariencia empresarial, pulida y rigurosa. Conservar identidad SolarSim y contenidos del negocio. Añadir lista compacta de documentos junto a tarjetas, con mismos filtros, acciones y arrastre, y guardar la elección. Ajustes se organiza por categorías navegables y conserva borradores visitados durante la apertura.

## Funciones y límites

Proyección de autoconsumo es la función de cálculo configurable: experimental y apagada por defecto. Legacy usa reparto 75% sin baterías/90% con baterías confirmado por el propietario. ADMIN define política para su organización; miembros la aplican. Preferencia local para trabajo sin cuenta. Ver docs/APPLICATION_FEATURES.md para precedencia y cálculo.

Plataforma Electron: mínimo 1024×700; se conservan modo claro/oscuro y controles por teclado.

## SolarSim Web y contexto de uso

SolarSim se usa casi siempre en oficina: luz interior, reuniones, un escritorio con el portátil y, al lado, el teléfono o la tableta. La web es la misma app (mismo dominio, datos, cálculos y asistente):

- **Escritorio web (1024 px o más) y Electron**: exactamente la interfaz de escritorio (dock, explorador, cabecera, vistas y asistente acoplado o flotante). Electron la conserva a cualquier ancho, también en pantalla dividida.
- **Móvil web (menos de 1024 px)**: entra directamente al asistente como pantalla principal, con accesos rápidos a vistas, modos y acciones; el botón «Chat» vuelve a la conversación desde cualquier vista sin perder la propuesta abierta. Cambiar el tamaño de la ventana no reinicia la conversación ni cambia de vista o de propuesta.

Lenguaje visual autorizado por el propietario (2026-12): estética ejecutiva y de estudio técnico. Capas tonales refinadas en claro y oscuro, sombras suaves, jerarquía tipográfica nítida con cifras tabulares (kWp, kWh, USD, RD$), verde esmeralda Electsun para la acción principal y ámbar solar puntual para generación y energía; selección, cursor, barras de desplazamiento y foco siguen el tema. Brief de la superficie: `.impeccable/surfaces/web-mobile-copilot.md`.

## Criterio de calidad de estas superficies

Modo Operate: nombres completos legibles, unidades explícitas, estado de sincronización honesto, acciones accesibles y categoría activa inequívoca. Superficies neutras, jerarquía tipográfica de producto y verde para selección/acción. Contraste WCAG AA como mínimo (AAA en el texto de la conversación) y objetivos táctiles de 44 px en móvil. Sin rejillas de tarjetas iguales ni tarjetas anidadas, sin rótulos decorativos sobre encabezados, sin degradados de texto, sin bordes izquierdos gruesos de adorno y sin emojis como iconos. No añadir claims comerciales, datos inventados, adornos de marketing ni rediseñar las páginas del dossier PDF como efecto colateral.
