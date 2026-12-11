---
name: SolarSim Pro — Centro empresarial
description: Sistema operativo de formularios y equipos, extendido desde Dashboard y Ajustes; asistente IA, inventario y resumen comercial conservan el mundo heredado.
colors:
  cc-bg: "#f6f8fa"
  cc-panel: "#fff"
  cc-border: "#dce2e8"
  cc-text: "#182230"
  cc-muted: "#536174"
  cc-selected: "#e8f7f0"
  cc-green: "#067451"
  cc-bg-dark: "#141619"
  cc-panel-dark: "#1c1f23"
  cc-border-dark: "#363b43"
  cc-text-dark: "#f1f3f5"
  cc-muted-dark: "#abb4c0"
  cc-selected-dark: "#123d30"
  cc-green-dark: "#6be0b5"
  action-green: "#087b58"
  action-green-hover: "#066344"
  danger: "#c93545"
  danger-dark: "#ff9aaa"
  error-bg: "#fff0f0"
  error-text: "#ad2435"
  error-bg-dark: "#401e25"
  error-text-dark: "#ffc0c9"
  ai-chat-bg: "#f6f6f4"
  ai-chat-panel: "#ffffff"
  ai-chat-raised: "#efeeea"
  ai-chat-text: "#111114"
  ai-chat-muted: "#52525b"
  ai-chat-border: "#e5e4df"
  ai-chat-control-border: "#77766f"
  ai-chat-ink: "#111114"
  ai-chat-ember: "#e8541e"
  ai-chat-ember-ink: "#b53d0e"
  ai-chat-green: "#0d7a4e"
  ai-chat-warn: "#b45309"
  ai-chat-dark-bg: "#0b0b0e"
  ai-chat-dark-panel: "#141418"
  ai-chat-dark-raised: "#1e1e24"
  ai-chat-dark-text: "#f4f4f6"
  ai-chat-dark-muted: "#a1a1aa"
  ai-chat-dark-border: "#26262e"
  ai-chat-dark-ember: "#ff6b35"
  ai-chat-dark-green: "#4ade80"
  ai-chat-dark-warn: "#fbbf24"
  assistant-message-bg: "#26374d"
  assistant-muted: "#bac7d8"
  assistant-control-border: "#52647b"
  assistant-focus: "#70dbb4"
  ms-bg: "#f2f4f7"
  ms-surface: "#ffffff"
  ms-raised: "#f6f7f9"
  ms-border: "#d9dee5"
  ms-control-border: "#76828f"
  ms-text: "#131a24"
  ms-muted: "#4b5868"
  ms-accent: "#067451"
  ms-accent-soft: "#e2f4ec"
  ms-accent-ink: "#05593f"
  ms-solar: "#8f5200"
  ms-bg-dark: "#0f131a"
  ms-surface-dark: "#171c25"
  ms-raised-dark: "#1f2631"
  ms-border-dark: "#2d3643"
  ms-control-border-dark: "#74839a"
  ms-text-dark: "#f1f4f8"
  ms-muted-dark: "#aeb9c7"
  ms-accent-dark: "#5fd9ae"
  ms-accent-soft-dark: "#123a2e"
  ms-accent-ink-dark: "#a5efd3"
  ms-solar-dark: "#fbbf24"
typography:
  headline:
    fontFamily: "Inter, sans-serif"
    fontSize: "24px"
    fontWeight: 650
    letterSpacing: "-.025em"
  shell-title:
    fontFamily: "Inter, sans-serif"
    fontSize: "18px"
    fontWeight: 650
    letterSpacing: "-.025em"
  title:
    fontFamily: "Inter, sans-serif"
    fontSize: "16px"
    fontWeight: 600
  body:
    fontFamily: "Inter, sans-serif"
    fontSize: "14px"
    fontWeight: 400
  label:
    fontFamily: "Inter, sans-serif"
    fontSize: "13px"
    fontWeight: 550
  table-label:
    fontFamily: "Inter, sans-serif"
    fontSize: "12px"
    fontWeight: 600
  summary-metric:
    fontFamily: "Inter, sans-serif"
    fontSize: "23px"
    fontWeight: 600
    letterSpacing: "-.02em"
  summary-metric-compact:
    fontFamily: "Inter, sans-serif"
    fontSize: "20px"
    fontWeight: 600
    letterSpacing: "-.02em"
rounded:
  control: "8px"
  container: "12px"
  pill: "999px"
spacing:
  control-gap: "8px"
  action-gap: "12px"
  field-gap: "20px"
  section-gap: "24px"
components:
  button-primary:
    backgroundColor: "{colors.action-green}"
    textColor: "{colors.cc-panel}"
    rounded: "{rounded.control}"
    padding: "9px 13px"
  button-primary-hover:
    backgroundColor: "{colors.action-green-hover}"
  button-secondary:
    backgroundColor: "{colors.cc-panel}"
    textColor: "{colors.cc-text}"
    rounded: "{rounded.control}"
    padding: "9px 13px"
  form-container:
    backgroundColor: "{colors.cc-panel}"
    textColor: "{colors.cc-text}"
    rounded: "{rounded.container}"
    padding: "28px"
  input:
    backgroundColor: "{colors.cc-panel}"
    textColor: "{colors.cc-text}"
    rounded: "{rounded.control}"
    padding: "10px 12px"
  navigation-selected:
    backgroundColor: "{colors.cc-selected}"
    textColor: "{colors.cc-green}"
    rounded: "{rounded.control}"
    padding: "9px 13px"
  ai-button-primary:
    backgroundColor: "{colors.action-green}"
    textColor: "{colors.cc-panel}"
    rounded: "{rounded.control}"
    padding: "8px 12px"
    height: "36px"
  ai-button-secondary:
    backgroundColor: "{colors.cc-panel}"
    textColor: "{colors.cc-text}"
    rounded: "{rounded.control}"
    padding: "8px 12px"
    height: "36px"
  ai-review-input:
    backgroundColor: "{colors.cc-panel}"
    textColor: "{colors.cc-text}"
    rounded: "{rounded.control}"
    padding: "9px 10px"
    height: "40px"
---

# Design System: SolarSim Pro — Centro empresarial

## Overview

**Creative North Star: "Centro de trabajo empresarial"**

El centro empresarial extiende la identidad de SolarSim: Inter, superficies neutras y verde para acciones y selección. Su carácter empresarial procede de la jerarquía de formularios, navegación explícita y tablas de miembros, sin decoración de marketing.

Esta extracción documenta la superficie empresarial implementada, no impone sus valores locales al simulador o al dossier PDF. Los colores `cc-*` pertenecen al ámbito del centro; Dashboard y Ajustes conservan sus propios tokens. La fuente normativa es `src/components/companies/company-center.css`, con tipografía heredada de `src/index.css`.

**Key Characteristics:**
- Formularios por propósito y tablas legibles.
- Tema claro y oscuro mediante roles equivalentes.
- Selección verde, bordes finos y superficies planas.
- Acciones explícitas próximas al contenido que modifican.

### Extensión: asistente IA e inventario

La extensión conserva el mismo mundo Operate. La evidencia normativa adicional es `EquipmentManagerSettingsTab.tsx` y el panel del asistente (`src/features/assistant/chat.css`). El modal «Asistente de propuestas» (`ai-invoice`, su hoja `proposal-workspace.css` con los roles `--pw-*` y su revisión por pestañas) se retiró en F6: las secciones de este documento que lo describían se eliminaron. El asistente usa el mismo tema en las tres superficies (web móvil, web de escritorio y Electron): alabastro en claro y obsidiana en oscuro, con acento coral solar y tokens locales `ai-chat-*` (sección «Asistente en las tres superficies»); el catálogo usa clases Tailwind equivalentes, sin convertir esas clases en tokens globales. Esta extracción registra únicamente esas superficies, sin reemplazar el sistema empresarial ni canonizar el PDF. La edición final del catálogo se evidencia además en `common/equipment/EquipmentOffersEditor.tsx`, `EquipmentAssetsEditor.tsx`, `EquipmentImagePreview.tsx` y `AIDatasheetScannerModal.tsx`.

La navegación del asistente reutiliza el dock principal completo, con su estado IA violeta heredado; no contiene una cabecera horizontal exterior. La fuente de ese patrón compartido es `src/components/layout/PrimaryIconDock.tsx`.

### Extensión: resumen de propuesta y seguimiento comercial

El resumen conserva el mundo Operate existente. La fuente adicional es `src/components/hub/project-summary.css`, `ProjectHubView.tsx`, `components/ProposalEnergyOverview.tsx`, `components/ProposalHistory.tsx`, `src/features/proposals/`, las vistas de tarjetas/lista de Dashboard y `common/Header.tsx`. Los roles locales `--ps-*` y `--pc-*` reutilizan los valores de fondo, panel, borde, texto, texto secundario y verde ya registrados; no crean otra identidad. El contrato concreto de esta superficie permanece en `.impeccable/surfaces/proposal-summary.md`.

## Colors

Neutros fríos en claro, grafito en oscuro y un acento verde funcional. El frontmatter registra los valores literales de la implementación; los sufijos `-dark` describen sus equivalentes de tema, no una segunda identidad.

### Primary

El verde de acción se usa en botones primarios y su variante de hover. El verde contextual se usa en selección, foco y estado; aumenta su luminosidad sobre grafito. El fondo seleccionado mantiene una zona verde tenue en ambos temas.

### Neutral

Los roles de fondo, panel, borde, texto y texto secundario distinguen estructura y legibilidad. El fondo de campo coincide con el panel en claro y con el fondo principal en oscuro. No se añade un token duplicado para esa coincidencia.

### Named Rules

**The Estado antes que adorno Rule.** El verde identifica selección, foco, estado o acción; la identidad corporativa cargada por el usuario no recolorea los controles de gestión.

Los rojos registrados corresponden a acciones destructivas y avisos de error, con variantes específicas de fondo y texto por tema; no son acentos decorativos.

### Extensión IA

La revisión usa verde contextual para foco y pestaña activa; preparar/aplicar conserva verde de acción y blanco. El chat sigue el tema de la app (alabastro en claro, obsidiana en oscuro): lienzo, tarjetas y compositor se separan tonalmente; la acción primaria es tinta (obsidiana en claro, marfil en oscuro); el coral solar marca lo vivo (punto, orbe, progreso), el esmeralda lo verificado y el ámbar lo pendiente. Estos roles pertenecen al chat y no recolorean el centro empresarial. Los avisos de revisión usan superficie de fondo y texto secundario; los bloqueadores usan el rol de error. El estado deshabilitado reduce opacidad: no expresa disponibilidad comercial ni resultados del análisis.

### Extensión de catálogo

Los enlaces de ficha e imágenes y la nota de conversión monetaria usan un verde más oscuro sobre blanco y más luminoso sobre grafito. La potencia del inversor conserva la misma equivalencia de contraste. Guardar e importar usan verde de acción con texto blanco y un hover más oscuro. Son variantes locales del catálogo; no sustituyen los roles `cc-*` ni `--pw-*`.

### Extensión de resumen y decisión

Aprobada usa verde contextual sobre fondo seleccionado; rechazada usa los roles de error. En espera y de prueba conservan selector neutro con texto explícito: el color no sustituye la decisión. El consumo del gráfico usa azul grisáceo y la generación verde, con leyenda y tabla mensual. Los literales locales de consumo se mantienen en el componente, sin incorporarlos como un acento global. La interfaz comercial distingue visualmente decisión, permisos y sincronización.

## Typography

**Body Font:** Inter con fallback sans-serif. La misma familia se utiliza en títulos; no hay un display editorial independiente en esta superficie. Los códigos de invitación usan monospace nativo como datos técnicos, no como lenguaje de marca.

### Hierarchy

- **Headline:** título de tarea, con espaciado ligeramente cerrado.
- **Shell title:** título persistente en la cabecera.
- **Title:** encabezados de formulario y sección.
- **Body:** explicación y valores editables en peso regular; los párrafos tienen interlínea (1.6) y ancho máximo (72ch).
- **Label:** etiqueta persistente de campo, en caja natural.
- **Table label:** nombres de columnas y pequeñas acciones de tabla.

### Named Rules

**The Jerarquía de trabajo Rule.** Los títulos identifican la tarea; las etiquetas permanecen en caja natural y los valores editables usan peso regular.

### Extensión IA e inventario

El asistente reutiliza texto operativo de (14px), títulos de sección de (16px), etiquetas de (13px) y contexto/nota de (12px). El encabezado local del modal usa (21px) y no redefine el título de pantalla del centro. Valores de consumo, cantidades y potencia usan numerales tabulares. El inventario mantiene nombre destacado y una línea secundaria de marca/modelo/tipo, sin convertir todo el catálogo en mayúsculas.

### Extensión de cifras de resumen

Las cuatro métricas repiten el rol `summary-metric`, con cifras tabulares, peso seminegrita y unidades subordinadas. El rol `summary-metric-compact` entra hasta (1150px); la defensa bajo (600px) reutiliza el tamaño de título de cabecera. Son roles de cifras del resumen, no nuevos tamaños para campos o navegación. Los títulos de sección conservan (16px/600), las etiquetas y botones (13px/550), las ayudas y cabeceras de tabla (12px). Los datos permanecen separados de sus unidades.

## Layout

La cabecera ocupa (64px); el cuerpo separa navegación lateral y contenido con scroll propio. En escritorio amplio, la navegación mide (264px), el área principal usa padding (36px 40px) y el contenido se limita a (980px), centrado en el espacio disponible. Los formularios agrupan dos columnas iguales con separación de campo; dirección y campos largos pueden abarcar ambas columnas. Las acciones se alinean al final y permiten wrap.

En el breakpoint implementado (1100px), la navegación pasa a (220px), el padding principal a (28px 24px) y el del formulario a (22px). Es una aplicación Electron para Linux y Windows, verificada desde (1024×700). El CSS también contiene una disposición defensiva bajo (760px): navegación superior envolvente y campos de una columna. Esto describe el código existente; no constituye un compromiso de producto móvil.

### Extensión IA e inventario

El asistente ocupa toda la ventana (100vw × 100dvh), sin margen exterior ni ancho máximo. El dock principal compartido ocupa (64px) y toda la altura a la izquierda, sin cabecera horizontal exterior. En el cuerpo restante, conversación/compositor comienza con ancho (360px), ajustable con divisor por puntero o teclado. El ajuste limita el ancho entre (280px) y el menor de (720px) o ventana menos dock (64px) y revisión reservada (400px). Flechas cambian el ancho en (24px); Home recupera el ancho automático, el mayor valor entre (330px) y (30%). La revisión ocupa el espacio restante. Ambas zonas tienen scroll propio; el pie de revisión queda fuera del scroll y la confirmación antecede crear/actualizar. A (1100px), el ancho automático del chat pasa a (300px); un ancho ajustado tiene precedencia y se reducen paddings; la vista principal de referencia es (1280×720) y el mínimo de producto sigue siendo (1024×700). Bajo (760px), el código apila ambas zonas como defensa, sin afirmar soporte de producto móvil.

Los formularios de revisión usan dos columnas con separación de (16px); campos largos abarcan ambas. Los doce consumos editables usan cuatro columnas; el gráfico conserva doce grupos mensuales con dos barras por grupo. Los ítems y descuentos se editan en tres columnas, reducidas a dos a (1100px). Los grupos de equipos alinean modelo, unidades y quitar; las notas de precio tienen su propia línea. El inventario usa una tabla compacta con nombre/modelo, nominal, ofertas y acciones, precedida por búsqueda y filtros. El flujo concreto queda en `.impeccable/surfaces/ai-proposal-inventory.md`, no como composición obligatoria de toda pantalla futura.

### Editor de catálogo e importación de fichas

El editor limita su ancho a (768px) y su altura a (90vh); cabecera, formulario desplazable y pie se distribuyen en columna. El formulario usa padding de (20px) y separación de (16px). El pie queda fuera del scroll, no se contrae y mantiene cancelar/guardar accesibles después de editar especificaciones, ofertas o adjuntos. Ofertas y documentos comparten contenedores de sección con padding de (16px), no modales comerciales adicionales.

El importador de fichas limita su ancho a (896px) y su altura a (92vh); cabecera y pie rodean el contenido desplazable. Las variantes se separan con divisores, nombre y modelo se alinean en dos columnas y las especificaciones principales en cuatro columnas; la disposición defensiva reduce estas a dos. Más especificaciones se abre mediante un control de detalle. Estas dimensiones describen los diálogos locales y no amplían el mínimo de producto.

### Resumen de propuesta y lista de inicio

El resumen ocupa el espacio restante del shell y tiene scroll vertical propio, padding (28px 32px) y columnas de contenido flexible más seguimiento comercial (340px), con separación (24px). Las secciones usan padding (24px). Hasta (1150px), el padding general pasa a (24px), el panel lateral a (300px), la separación a (16px) y las secciones a (20px). Hasta (1000px), las columnas se apilan y seguimiento aparece primero; los campos de estado/responsable se alinean en dos columnas y la nota/acciones abarcan el ancho. Las cuatro métricas pasan a dos columnas. Bajo (600px), campos y datos descriptivos pasan a una columna; las pestañas permiten scroll horizontal. A partir de (1700px), el padding lateral crece alrededor de un contenido de referencia de (1500px). Estas defensas no amplían el mínimo Electron de (1024×700).

Tarjetas y lista mantienen el selector comercial cerca de la identidad. El selector rápido reserva ancho entre (210px) y (230px), con altura mínima (36px); en lista, su celda reserva al menos (244px). La tabla admite desplazamiento horizontal y conserva ancho mínimo (760px), aumentado a (1120px) en el breakpoint `xl` de Tailwind (1280px). Bajo ese breakpoint, distribuidora/tipo/fecha aparecen bajo el documento en vez de ocupar columnas independientes. La decisión y sus acciones permanecen disponibles.

## Elevation & Depth

La superficie empresarial usa capas tonales, bordes de un píxel y espacio. No hay sombras en sus formularios, controles o navegación. El foco es una señal de interacción: contorno de dos píxeles en verde contextual y offset de tres píxeles. No es elevación ornamental.

### Named Rules

**The Superficie plana Rule.** La separación ordinaria se construye con fondo, borde y espacio; los formularios y tablas del centro no requieren sombras.

### Extensión modal IA

El asistente de ventana completa no tiene sombra exterior. Cabecera, pestañas, secciones y pie se separan con divisores de dos píxeles; filas de tabla y mensajes mantienen bordes de un píxel. La conversación usa capas tonales y mensajes delimitados. No se trasladan esas dimensiones de divisor a formularios del centro ni a filas de inventario. El punto de actividad pulsa únicamente durante una solicitud y pierde animación con `prefers-reduced-motion`; no es un acento decorativo persistente.

### Extensión de catálogo

**The Ofertas en contexto Rule.** Las ofertas de un modelo se editan en su misma sección, separadas por divisores horizontales; el contenedor agrupa la tarea sin añadir una tarjeta elevada por proveedor. El importador también separa variantes con divisores y reserva el fondo de aviso para coincidencias o resultados. La sombra pertenece al diálogo completo.

### Extensión de resumen

Las secciones técnicas, energéticas y comerciales permanecen planas, con borde fino y capas tonales. El foco visible usa contorno de dos píxeles con offset de dos; no expresa guardado ni sincronización. La cabecera compartida conserva su sombra tenue heredada para la vista activa; esa excepción de navegación no convierte los paneles del resumen en tarjetas elevadas.

## Shapes

Los controles, avisos y elementos seleccionados usan esquinas de control; los formularios usan esquinas de contenedor. La tabla mantiene filas rectangulares separadas por líneas horizontales, sin cápsulas por celda. El contrato inicial hablaba de formas de 12px; el código final distingue deliberadamente contenedores de 12px y controles de 8px.

La extensión IA usa una envolvente de ventana completa sin redondeo, controles y avisos de (8px), mensajes de conversación de (10px) y filas rectangulares con divisores. El inventario conserva filas de tabla; no añade cápsulas por modelo o métricas decorativas.

El resumen conserva contenedores de (12px), controles de (8px), filas rectangulares y divisores horizontales. Sus pestañas redondean sólo las esquinas superiores; las barras energéticas tienen un pequeño remate superior propio del gráfico, no una nueva escala de contenedores.

## Components

### Buttons

Botones de texto con iconos SVG cuando ayudan a identificar la acción. Altura mínima (38px), peso (550), borde fino y separación interna (8px). El botón secundario usa panel y borde del tema; el primario conserva verde de acción y texto blanco en ambos temas. Hover secundario usa fondo seleccionado. Disabled reduce opacidad a (0.5). Las variantes destructivas cambian el color del texto, sin convertirlas en acción principal.

### Cards / Containers

El formulario agrupa identidad, recursos o tarea de gestión. Fondo de panel, borde fino y padding de contenedor; no sombra. Las subsecciones usan un divisor superior y separación vertical, evitando anidar tarjetas para cada campo.

### Inputs / Fields

Etiqueta encima del campo con separación (8px). Altura mínima (42px), borde fino y fondo de campo por tema. Los valores se leen en peso regular; campos de solo lectura y placeholders usan texto secundario. Textareas permiten resize vertical y altura mínima (90px). El foco conserva el mismo contorno que los botones.

### Navigation

La navegación lateral usa botones de ancho disponible y altura mínima (44px), alineados a la izquierda. El estado `aria-current=page` se refleja con fondo seleccionado y texto verde contextual. Las subsecciones de organización se muestran como botones agrupados sobre un divisor, con el mismo tratamiento activo.

El asistente reutiliza `PrimaryIconDock` completo, con tema, proyectos, simulador, herramientas IA, nueva simulación, papelera, actualizaciones y ajustes. `assistantActive` marca IA como página actual con el tratamiento violeta heredado y evita marcar el proyecto o simulador de fondo. `beforeNavigate` llama al cierre del asistente antes de cambiar de destino; ese cierre cancela el análisis en curso. Los estilos de campos y botones del asistente se limitan al cuerpo de propuesta, de modo que el dock conserva sus clases y estados compartidos.

### Member table

Cabeceras pequeñas en texto secundario; filas con padding (14px 12px), borde inferior y acciones cerca del miembro. El contenedor permite scroll cuando la tabla lo necesita; no se ocultan acciones para simular una densidad menor.

### Notices

El aviso contextual usa fondo seleccionado, esquinas de control y padding (13px 16px). La variante de error usa los roles rojos por tema. La presencia de un componente no sustituye el contenido: los mensajes deben comunicar resultado o siguiente paso. La variante de error conserva su distinción de estado frente al aviso contextual.

### Asistente IA: compositor y conversación

El compositor compartido (`ChatComposer`, del asistente de la app) es una cápsula flotante de cerámica (radio 24px) con sombra suave: fichas de adjuntos dentro, textarea sin tirador que crece hasta (220px) y luego desplaza, «+» y micrófono como botones circulares con filete (36px) y enviar como botón circular de tinta (38px; 36px en móvil) con flecha. En móvil es una píldora de una sola fila (48px vacía: «+», texto, micrófono, enviar), sin sombra ni pista visible (la pista queda para lectores de pantalla); crece hacia arriba hasta (32dvh), con las fichas de adjuntos encima del texto. Enter envía, Shift+Enter salta línea (Ctrl/Cmd+Enter también envía; nunca durante composición IME). Junto a los botones, una pista visible explica el atajo o, si no se puede enviar, el motivo (sin clave, sin texto); el botón deshabilitado pasa a la capa elevada con icono secundario, sin depender de opacidad. Durante un turno (F5b) el campo sigue editable, Enviar deja el mensaje en cola hasta terminar el paso en curso y Detener es un botón aparte, a su izquierda; Esc nunca detiene. Se aceptan archivos arrastrados a la caja.

Asistente general, panel completo (F5b, [ADR 0012](docs/adr/0012-panel-completo-del-asistente.md)). Flotante abajo a la derecha (radio 22px, sombra de panel) o, en simulador, resumen y PDF con al menos 640px libres para el contenido, acoplado como columna derecha a toda la altura: sin sombra ni radio, divisor de un píxel a la izquierda que se arrastra (entre 280px y 720px, flechas de 24px, Home al ancho de fábrica de 380px). Es el mismo elemento en los dos modos. El botón «Asistente» es una cápsula de tinta con insignia de 10px: coral que respira mientras trabaja (sin animación con `prefers-reduced-motion`) y ámbar con respuesta o cambios sin ver. El mensaje en cola es una burbuja con borde discontinuo y «Editar». Los cambios de un turno se muestran con la tarjeta de cambio de F5a. El foco de la caja usa borde de control y halo coral suave. Errores y ajustes pendientes aparecen como avisos sobre la caja.

La conversación usa `ChatMessage` compartido: usuario en burbuja alineada a la derecha, ancho máximo (85%), padding (10px 14px), esquinas (18px 18px 4px 18px), con fichas de los archivos enviados; usuario en obsidiana con texto blanco (en oscuro, `#23232b` con filete); asistente como texto continuo sin tarjeta, con el mini orbe (20px, 22px en móvil) y autor «SolarSim IA»; los errores del análisis usan la misma columna con marca y etiqueta «No se completó» en roles de bloqueo. El markdown seguro compone párrafos, títulos de (15px), listas con viñeta coral y negritas. El turno en curso muestra solo estados reales (sección «Asistente en las tres superficies»), nunca el razonamiento del modelo. El desplazamiento sigue los mensajes nuevos mientras se está al final; si se sube a leer, aparece «Ir al final». El estado vacío es la portada (compacta en el panel) con sugerencias flotantes que rellenan el mensaje sin enviarlo. Límites de archivos y privacidad se consultan en un detalle desplegable.

### Inventario: modelos y ofertas

Nombre completo clicable, potencia/capacidad con unidad, especificación secundaria y ofertas junto a editar/eliminar. Sin precio disponible es un estado visible, no un importe cero inventado. Con sesión, el precio genérico del modelo va en una línea gris de (12px) bajo las ofertas («Genérico US$ X»); sin genérico no se añade línea. Acciones de importar ficha, importar precios y nuevo equipo preceden búsqueda/filtros. Los modelos usan contraste equivalente claro/oscuro y acciones de icono con nombre accesible.

### Inventario: edición de ofertas y adjuntos

La sección de precios mantiene proveedor y SKU en dos columnas; moneda, precio unitario y existencias en tres. Notas y quitar cierran cada fila. Añadir oferta permanece junto al título de sección y el estado vacío explica el siguiente paso. Campos operativos usan texto de (14px) y etiquetas/contexto de (12px), con bordes y superficies equivalentes por tema. La conversión DOP muestra la tasa editable y el importe almacenado en USD en su propia línea, sin esconderlo en un tooltip. Las ofertas quedan en el formulario hasta confirmar el equipo. El precio genérico aparece encima de las ofertas como texto gris de solo lectura, con la pista de que se cambia desde las ofertas del equipo.

Ficha e imágenes se agrupan después de ofertas: selección de archivo, nombre descargable y desvincular quedan próximos. Las imágenes usan miniaturas contenidas de (64px), con nombre alternativo y reserva neutra cuando la vista previa no está disponible. La interfaz distingue catálogo local de adjuntos del servidor, informa el requisito de sesión y muestra procesamiento/error junto a la tarea. Guardar queda deshabilitado mientras se procesa un adjunto; el pie visible conserva cancelar.

### Inventario: revisión de ficha importada

Cada variante ofrece selección explícita, nombre/modelo editables y campos con unidades; los valores ausentes muestran «Sin dato». Las especificaciones adicionales se despliegan debajo de la misma variante. Una posible coincidencia usa aviso ámbar con explicación y opciones visibles para actualizar el equipo o crear un modelo independiente. La selección y el resultado no se comunican sólo por color. El pie mantiene analizar/importar próximos al estado y permite cerrar; errores y resultados usan semántica de alerta/estado.

### Asistente general experimental

La conversación vive en un panel local, encendido por defecto (F5b) y disponible en todas las vistas de trabajo. El control de apertura aparece abajo a la derecha, a (24px) de ambos bordes. El panel usa ancho (400px), ampliable a (600px), con límite de ancho de ventana menos (90px); altura normal hasta (680px) y ampliada hasta (820px), limitadas por viewport. Bajo (760px), el margen pasa a (12px) y el límite de ancho a ventana menos (24px). Cabecera, log desplazable y compositor permanecen en columna. La superficie (alabastro u obsidiana según el tema) usa radio (22px), borde fino y sombra de panel; esta elevación pertenece al panel flotante, no a las tablas de gestión.

La cabecera conserva la estructura operativa: alto mínimo (56px), filete inferior, título (14px/650), contexto secundario y controles de icono circulares (34px), sin introducir una nueva rampa global. Ofrece reiniciar, ampliar/comprimir y cerrar; durante consulta el envío pasa a cancelar. El textarea tiene altura (64–160px), radio (12px) y foco visible. Contexto y privacidad se presentan en un detalle desplegable. Las tarjetas de resultado del chat antiguo (propuestas y equipos con vista previa de imágenes y primera página PDF) se retiraron en F6: el panel pinta la tarjeta de cambio (`ChangeCard`). Este registro deriva de `src/features/assistant/chat.css`, `ChatMessage.tsx` y `AppAssistant.tsx`; no declara integración MCP-UI.

La estructura y valores anteriores se contrastaron con código y fixtures locales. El finish reviewer emitió `ship` sobre cinco capturas a resolución nativa (1280×720, 1286×900 y mínimo 1024×700): `confirmed-light.jpg`, `equipment-dark-expanded.jpg`, `proposal-chat-light.jpg`, `proposal-minimum-dark.jpg` y `global-minimum-dark.jpg`, en `/tmp/solarsim-global-qa/`. `assets-preview.jpg` documenta además imagen y primera página PDF sintéticas después de corregir el iframe. La evidencia cubre esas superficies y estados de QA; solo se hicieron GET a archivos del servidor local, sin llamadas Gemini ni escrituras en producción. Las capturas son evidencia de prueba, no recursos del producto; los adjuntos empresariales y el modelo real quedan fuera de esta verificación.

### Navegación de propuesta y secciones del resumen

La cabecera compartida ofrece Resumen, Simulador y Propuesta PDF sobre la misma propuesta activa, con `aria-current=page`, texto y SVG. El resumen contiene su navegación local Vista general, Finanzas e Historial y versiones; fondo seleccionado y verde contextual identifican la sección activa. Finanzas presenta sus paneles y el seguimiento comercial explícito, sin repetir el selector segmentado del simulador. Ver documento y compartir quedan como acciones próximas a la identidad; las herramientas de edición/exportación PDF conservan su vista propia.

### Resumen técnico, energía y finanzas

Las cifras principales separan potencia instalada, precio cotizado, ahorro estimado del primer año y retorno simple estimado. El sistema propuesto usa tabla de modelo, cantidad y nominal unitario, con tipo subordinado. Balance energético combina totales anuales, gráfica de (240px), leyenda y detalle mensual desplegable; consumo y producción tienen nombre y unidades. Un texto accesible resume el gráfico. No se presenta cobertura energética como ahorro monetario. Finanzas usa pares etiqueta/valor y separa precio pagable, ITBIS, crédito fiscal e inversión neta; la aclaración fiscal acompaña los importes. Los cálculos vienen del motor y del modo energético efectivo.

### Seguimiento comercial y resultados de inicio

El selector rápido compartido entre tarjeta y lista cambia sólo la decisión; detener propagación evita abrir o arrastrar la propuesta al operarlo. Su nombre accesible identifica la propuesta y los errores aparecen junto al campo con semántica de alerta. El panel detallado separa el estado actual del registro de reportes. El selector actual sigue siendo independiente; cada reporte conserva estado, responsable, autor, fecha, identificador y nota propios. El formulario de nuevo reporte mantiene etiquetas visibles, separación de campos (16px), textarea redimensionable de al menos (100px), guardar y cancelar. La casilla explícita permite actualizar también el estado y responsable actuales; registrar un reporte no reescribe los anteriores. Los controles deshabilitados comunican solo lectura, conflicto o falta de permiso.

**The Decisión independiente Rule.** Estado comercial, estado documental y sincronización se muestran por separado. Guardar un reporte confirma el equipo local y anuncia envío posterior al sincronizar; no presenta esa operación como confirmación del servidor. Las cifras aprobadas describen cotizaciones actuales y conservan esa aclaración junto a los resultados.

Inicio filtra la decisión comercial con un selector compacto en la barra superior, junto al buscador y con el mismo borde, altura y fondo; cada opción muestra su contador y el estado activo usa el verde de selección. Bajo la barra, una línea secundaria de (11px) resume en espera, aprobadas, rechazadas y de prueba; «Por responsable» abre bajo demanda un panel flotante (Escape o clic fuera lo cierran y el foco vuelve al botón) con tabla compacta de números tabulares y scroll horizontal. El popover «Filtros» ya no repite el estado. Su texto aclara el ámbito de búsqueda/carpeta, la exclusión de pruebas y papelera y el denominador de aprobación. Las propuestas de prueba conservan contador/filtro, pero no entran en la comparación comercial.

### Historial local y límites de evidencia

El historial se denomina local y separa las versiones con divisores, autor/fecha y acciones próximas: guardar, comparar y restaurar contenido. La comparación usa tabla con valores guardados y actuales; restaurar pide confirmación y explica que conserva el seguimiento comercial. Cambiar proyecto, espacio o sesión reinicia el ámbito de edición/comparación mediante claves de propietario; la documentación visual no sustituye las comprobaciones de permiso del store/API.

La evidencia de acabado aportada para esta extensión está en `.impeccable/review/hub-{light,dark}-{1400,1024}.png`, `hub-finance.png`, `dashboard-cards.png`, `dashboard-list.png` y `dashboard-list-1024.png`. El revisor cerró en `ship` tras resolver anchura del selector/lista y selector duplicado de Finanzas. Este registro se contrastó con las fuentes construidas; no verifica un despliegue de servidor ni sincronización entre dispositivos y no amplía la evidencia a otros estados o al PDF.

### Ofertas de un equipo: lista, editor e historial excluyentes

`SupplierPricesDetailModal.tsx` y `suppliers/equipment-offers.css` mantienen un diálogo nativo con los roles `--sp-*` de proveedores. Lista y editor ocupan alternativamente el mismo cuerpo; editar no abre otro modal ni deja una segunda lista debajo. La cabecera identifica equipo y precio de compra unitario USD; las filas separadas por divisores mantienen proveedor, importe, stock y acciones próximas. El formulario usa dos columnas, separación (20px), campos de al menos (40px) y notas a ancho completo. Volver a ofertas y cancelar protegen cambios sin guardar. Proveedor, precio positivo, duplicados y cambios concurrentes se validan antes de indicar guardado; el mensaje distingue persistencia local de sincronización pendiente.

Con sesión, la cabecera añade una línea gris «Genérico US$ X · fecha» (o «Sin precio genérico») con «Cambiar»/«Asignar» y «Quitar» como enlaces verdes; cambiar edita el importe en la misma línea (campo de 120px, Guardar/Cancelar compactos) y quitar pide confirmación. Tras guardar una oferta, la sugerencia de precio genérico ocupa el lugar del mensaje de guardado: una línea gris con un botón de contorno compacto y descartar; no es un diálogo ni un aviso de color. La misma línea se usa en la administración de proveedores y bajo el mensaje del catálogo tras guardar el editor del equipo. En el importador de precios, cada fila no omitida lleva bajo el precio la casilla «Actualizar genérico» en texto de (10px).

«Historial», un enlace verde más en esa línea gris (también para LECTOR), es el tercer estado del cuerpo: alterna con la lista y el editor, abre con «Volver a ofertas» y nunca otro modal. De arriba abajo: «El historial empieza el <fecha>» en gris de (12px) (con páginas aún sin cargar dice «Registros cargados desde <fecha>» y la variación y el resumen por mes añaden «(registros cargados)»), gráfico de línea de (220px) por fuente con el genérico como escalón discontinuo (colores locales de la serie en el componente, mismos ticks y rejilla que el balance energético, `role="img"` con resumen), variación a 3/6/12 meses en una línea con cifras tabulares, resumen por mes del año y tabla de registros. Las tablas usan divisores de un píxel, cabeceras de (12px) en texto secundario, scroll horizontal propio y celdas vacías para meses sin registros. Los registros anulados quedan en texto secundario con su estado; lo pendiente de sincronizar se dice en la columna de estado, sin color. «Anular» es un enlace por fila y pide confirmación (peligro solo si es el genérico vigente). Carga, sin conexión, API sin la función y error son una línea gris; «Cargar más» es un botón de contorno al final; si falla, una línea gris a su lado lo dice y el botón sigue para reintentar.

El diálogo mide hasta (720px), limitado al viewport menos (32px), con altura máxima (90vh), cabecera y pie propios y cuerpo desplazable. Bajo (600px), formulario y filas pasan a una columna. Los roles claros/oscuros equivalen a los neutros existentes; el pie usa la capa tenue de proveedores. Ofertas y organización de propuestas comparten sombra modal (`0 20px 64px #0004`) y backdrop (`#0008`); su radio local de (14px) no amplía la escala global de contenedores.

### Logotipos de encabezado por destino

`PDFDocumentDataEditor.tsx` conserva dos controles independientes: encabezado PDF, con vista previa sobre fondo oscuro, y encabezado web, con vista previa blanca para la versión a color. Ambos mantienen selección de archivo, cambiar y restaurar próximos a su vista previa, con nombres accesibles propios. La miniatura web contenida mide (96×48px). El texto explica que su cambio se aplica al publicar un enlace nuevo. Estos controles no extienden su tipografía compacta heredada ni rediseñan las páginas PDF.

### Familias de propuestas y menú contextual

`ProposalGroupControls.tsx`, `proposalGroups.ts` y `proposal-groups.css` reutilizan los neutros y el verde del mundo Operate. El menú se abre mediante clic derecho, gesto contextual del trackpad, tecla de menú o Shift+F10; dirige el foco a su acción y se descarta con Escape, Tab, clic exterior, scroll o cambio de tamaño. El diálogo ofrece principal, color editable y guardar/cancelar, con foco visible y errores próximos. Elegir otro principal muestra el color del destino; guardar ese enlace no cambia el color del grupo salvo una edición explícita del color.

**The Familia visible Rule.** La línea de color de (3px) identifica parentesco entre propuestas y está solicitada expresamente; no es un adorno de selección ni un patrón para formularios ajenos. La lista añade sangría de (20px) por nivel, limitada a seis niveles; las tarjetas conservan el desplazamiento local de (16px) para vinculadas. Texto e icono distinguen Principal, Vinculada y Principal no disponible. Los colores editables de familia pertenecen al contenido organizado, no recolorean navegación o acciones. La jerarquía conserva los filtros: ordena coincidencias por familias sin reinsertar antecesores ocultos y mantiene el orden visible de las vinculadas.

El arrastre espera (850ms) sobre destino antes de activar contorno, fondo contextual y «Soltar para enlazar»; sólo soltar después confirma el enlace. Salir del destino, Escape, fin del arrastre o perder foco cancela la preparación. El feedback permanece textual; hover y color no equivalen a un enlace guardado.

### Reportes comerciales conservados

`ProposalCommercialPanel.tsx` y `proposal-commercial.css` muestran primero el estado actual y después Reportes con contador y Nuevo reporte. El último reporte permanece abierto; los anteriores se consultan mediante detalles desplegables, con estado y fecha en el resumen. Nota preserva saltos de línea; responsable, autor e ID quedan en el cuerpo. Divisores finos y espaciado separan registros sin tarjetas anidadas. El formulario asigna ID y fecha al guardar; cancelar pide descartar si hay nota escrita. Una nota anterior se presenta como registro compatible cuando aún no existe colección de reportes. La colección persistida admite hasta (500); alcanzar ese límite deshabilita añadir, sin presentar los registros como actividad de servidor verificada.

Esta actualización documental se basa en las fuentes construidas citadas. No atribuye revisión visual a las capturas nuevas de `.impeccable/review/four-updates/`, que no se abrieron en este registro, ni confirma despliegue o sincronización entre dispositivos. No añade seguimiento comercial a Finanzas del simulador.

## Dock de parámetros (variante C)

El dock de parámetros del simulador (`src/components/simulator/sidebar/` y `params/`) usa un sistema plano propio, independiente de los roles `cc-*` del centro empresarial. Los colores son variables CSS `--pd-*` en `src/index.css`: los valores claros van en `:root` y los oscuros en `.dark`. Se registran como `pd-*` en `tailwind.config.js` (`theme.extend.colors`) y se consumen por clase (`bg-pd-panel`, `text-pd-muted`, `border-pd-border`). El modo oscuro vive en los tokens: ningún componente del dock lee `isDark` ni escribe un color suelto de Tailwind (`emerald-*`, `slate-*`, `amber-*`).

El dock solo tiene campos editables; las cifras resultantes (energía útil y autonomía, DC/AC, costo y venta por Wp, total de venta, factura mensual estimada) se ven en el visor. Secciones: «Proyecto y cliente», «Tarifas», «Equipos y precios», «Margen y mano de obra» y «Finanzas». En «Equipos y precios» cada tarjeta de equipo lleva en la fila 1 el selector de modelo (o marca y magnitud en modo Manual), en la fila 2 `[− cantidad +] × [$ precio] c/u` y en la fila 3, en gris a 11 px, «Auto-calcular» (solo el panel principal) a la izquierda y el proveedor asignado o «Genérico ⓘ» con «+ prov.»/«N prov.» a la derecha; la pregunta de la Regla 2 va debajo. Con «Directo $/W» la tarjeta no lleva precio. «Incluir» de las baterías es un `SquareSwitch` en su subencabezado, junto al «+». «Margen y mano de obra» deja fijación de precio, tasa DOP/USD, mano de obra ($/kWp), margen y sus chips.

### Tokens `pd-*`

| Token | Claro | Oscuro | Uso |
| --- | --- | --- | --- |
| `--ms-bg` | `#f6f6f4` | `#0b0b0e` | Lienzo alabastro / obsidiana |
| `--ms-surface` | `#ffffff` | `#141418` | Botones de la barra, cajón, hojas plegables |
| `--ms-raised` | `#efeeea` | `#1e1e24` | Pie del cajón, estado pulsado |
| `--ms-border` | `#e5e4df` | `#26262e` | Filetes (decorativos) |
| `--ms-control-border` | `#77766f` | `#6e6e78` | Borde de controles e interruptor (≥ 3:1) |
| `--ms-text` | `#111114` | `#f4f4f6` | Texto principal (≥ 7:1) |
| `--ms-muted` | `#52525b` | `#a1a1aa` | Texto secundario (≥ 4.5:1) |
| `--ms-ink` / `--ms-on-ink` | `#111114` / `#ffffff` | `#f4f4f6` / `#0b0b0e` | «Chat» fuera del chat, destino actual del cajón, interruptor encendido |
| `--ms-accent` / `--ms-on-accent` | `#b53d0e` / `#ffffff` | `#ff6b35` / `#0b0b0e` | Coral solar como texto y acento |
| `--ms-accent-soft` / `--ms-accent-ink` | `#fcebe2` / `#9c330b` | `#2a1710` / `#ffb08f` | Selección de texto y fondos coral suaves |
| `--ms-live` | `#e8541e` | `#ff6b35` | Punto vivo «Trabajando…», orbe, insignia |
| `--ms-solar` / `--ms-solar-soft` | `#b53d0e` / `#fdf0e8` | `#ff8a5c` / `#2b1a12` | Energía (kWp) |
| `--ms-ok` / `--ms-warn` | `#0d7a4e` / `#b45309` | `#4ade80` / `#fbbf24` | Verificado o listo / pendiente |
| `--ms-danger` | `#b3261e` | `#ffb4ab` | Acciones destructivas |
| `--ms-focus` | `#111114` | `#f4f4f6` | Anillo de foco (2 px, separación 2 px) |

Sombras con desplazamiento real: `--ms-shadow` (dos capas: 1 px de contacto y 8 a 10 px de caída) y `--ms-shadow-drawer` (caída lateral del cajón). `--ms-scrim` oscurece el fondo del cajón. `--mobile-topbar-h` vale 48 px; `--ms-control-h` (36 px) es el alto de los botones y `--ms-field-h` (40 px) el de los campos, que conservan letra de 16 px.

`--ms-bg` es también el color de las barras del sistema: `browserThemeColor` (`shellMode.ts`) lo publica en `theme-color` según el tema, y `index.html` y el manifiesto arrancan con el oscuro.

### Conversación y portada (`--chat-*`)

Son los tokens del asistente en las tres superficies (sección «Asistente en las tres superficies»); su lienzo, superficie, elevado, tinta y coral coinciden con `--ms-*` para que la barra superior y la conversación se lean como una sola pieza.

### Reglas de uso

- **Jerarquía.** Sobre la rampa existente: saludo de 21 px/650 con interlineado 1.2; títulos de vista 19–20 px; filas 14,5 px; cuerpo de 15 px en la conversación móvil (14 px en escritorio); botones y apoyo 13 px. Las cifras (kWp, kWh, USD, RD$, códigos) llevan `font-variant-numeric: tabular-nums`.
- **Color con oficio.** Tinta para lo que se acciona; coral solar para lo vivo y la energía; esmeralda para «Completa», «Listo» y lo verificado; ámbar para lo pendiente; «Incompleta» usa el aviso del chat. Ningún color es el único portador de un estado: siempre va con texto.
- **Formas.** Píldoras (radio completo) para destinos, sugerencias, el botón «Chat», estados y botones de las tarjetas; botones de la barra circulares; acciones rápidas de la portada en píldoras que fluyen en filas; 12 px en las filas del cajón. Sin tarjetas anidadas ni rejillas de tarjetas iguales.
- **Objetivos táctiles.** El dibujo es compacto (32–40 px) y el área táctil no: un pseudo-elemento (`.mobile-hit` y su regla en `index.css`) la lleva a 44 px donde los vecinos dejan hueco. En listas pegadas y tiras con desplazamiento propio no se amplía (taparía al vecino): filas de 40–44 px. Nunca por debajo de 24 px (WCAG 2.5.8). Las cabeceras de hojas conservan cierre y vuelta de 44 px. Sin media queries por ancho: todo cuelga del shell, y lo que no cabe envuelve.
- **Teclado virtual y áreas seguras.** El panel a pantalla completa rellena `env(safe-area-inset-*)` y, abajo, `max(env(safe-area-inset-bottom), var(--kb-inset))`; el campo del compositor usa 16 px.
- **Superficies del navegador.** `color-scheme`, `accent-color`, `::selection`, `caret-color`, `scrollbar-color` y el anillo de foco salen de los tokens, en claro y oscuro.
- **Movimiento.** Solo de estado: cajón, insignia, punto «Trabajando…», orbe y las animaciones de estado real del asistente; todo queda estático con `prefers-reduced-motion: reduce`.
- **Documento.** La hoja de 850 px se escala en su contenedor para verse entera; nunca se escala `.pdf-page` ni cambia el PDF exportado.

## Asistente en las tres superficies

Web móvil (pantalla completa bajo la barra superior), web de escritorio (≥ 1024 px) y Electron (cualquier ancho; flotante o acoplado entre 280 y 720 px, ampliar/comprimir) usan el MISMO panel, los mismos componentes y los mismos tokens. El simulador, el panel lateral, la cabecera y Ajustes de escritorio no cambian. Abrir, cerrar, acoplar o redimensionar nunca remonta la sesión ni pierde el hilo.

### Tokens `--chat-*` (`src/features/assistant/chat.css`)

Claro en `.assistant-widget`, oscuro en `.dark .assistant-widget`. Ninguna otra hoja define `--chat-*` ni usa colores sueltos (`testMobileContrast` lo comprueba y calcula WCAG en ambos temas).

| Token | Claro | Oscuro | Uso |
| --- | --- | --- | --- |
| `--chat-bg` / `--chat-panel` / `--chat-raised` | `#f6f6f4` / `#ffffff` / `#efeeea` | `#0b0b0e` / `#141418` / `#1e1e24` | Lienzo, tarjetas y compositor, iconos de tarjeta |
| `--chat-text` / `--chat-muted` | `#111114` / `#52525b` | `#f4f4f6` / `#a1a1aa` | Texto (AAA) y secundario (≥ 4.5:1) |
| `--chat-border` / `--chat-control-border` | `#e5e4df` / `#77766f` | `#26262e` / `#6e6e78` | Filetes / bordes de control (≥ 3:1) |
| `--chat-ink` / `--chat-on-ink` | `#111114` / `#ffffff` | `#f4f4f6` / `#0b0b0e` | Enviar, botones primarios, «Abrir asistente» |
| `--chat-focus` | `#111114` | `#f4f4f6` | Anillo de foco por teclado (2 px; ≥ 3:1 sobre lienzo, tarjeta y elevado; interior en el menú) |
| `--chat-user` / `--chat-user-text` | `#111114` / `#ffffff` | `#23232b` / `#fafafa` (filete `#34343f`) | Burbuja del usuario |
| `--chat-ember` / `--chat-ember-ink` | `#e8541e` / `#b53d0e` | `#ff6b35` / `#ff8a5c` | Punto vivo y núcleo del orbe / coral como texto |
| `--chat-green` | `#0d7a4e` | `#4ade80` | Listo, aplicado, verificado |
| `--chat-warn` / `--chat-warn-text` | `#b45309` / `#7a3e06` | `#fbbf24` / `#fde3a7` | Pendiente de confirmar |

### Componentes

Sin subtítulos, leyendas ni instrucciones permanentes en ninguna superficie: lo que no es un dato o una acción no se pinta (tampoco se convierte en insignia o tooltip). Los motivos de deshabilitado van en el nombre accesible.

- **Cabecera en móvil**: una sola fila de 48 px con menú, propuesta abierta (o «SolarSim IA»), nueva conversación y «⋯» (exportar, copiar registro, Ajustes de IA, Contexto y privacidad). La cabecera del panel se coloca en la fila de `MobileTopBar` por CSS, sin portal ni remontar. «Chat» solo aparece fuera de la conversación.
- **Portada en móvil** (`AssistantHome`, variante `screen`): orbe, una frase («Hola, … ¿Qué preparamos hoy?») y píldoras: las cinco acciones rápidas, adjuntar factura e «Ideas», que despliega las sugerencias. Centrada y sin desplazar, con o sin propuesta, desde 360 × 640. No repite la propuesta (está en la cabecera) ni las vistas (están en el cajón). PDF y Enlace sin propuesta quedan deshabilitados con su motivo en el nombre accesible.
- **Portada en el panel de escritorio** (variante `panel`): «Hola, …», Orbe Solar compacto y completamente estático (SVG, sin animación), titular «¿Qué preparamos hoy?» a dos tonos, la propuesta abierta (o «Ninguna propuesta abierta» como una línea discreta) y las cinco acciones rápidas como fichas compactas de icono + título (`Nueva propuesta`, `Escanear ficha`, `Escanear precios`, `PDF de la propuesta`, `Enlace de la propuesta`) que fluyen en filas: todas a la vista sin desplazar en el panel flotante de 1440 × 900. Sugerencias flotantes sobre el compositor (`AssistantHomePrompts`).
- **Tarjetas** (`DeliverablesCard`, `ScanReviewCard`, `ChangeCard`, «Propuesta creada»; piezas comunes en `cardChrome.tsx`): UNA superficie limpia (filete, radio 16–18 px, sin sombra pesada), sin cajas anidadas ni mini-paneles de KPIs, sin conteos duplicados, párrafos narrativos ni nombres técnicos de herramientas. Cabecera de icono pequeño + título + chip discreto (Listo, Parcial, Borrador, Aplicado…); cifras en una línea compacta (`13 pág. · 7.4 MB · 1 anexo`) o en filas separadas por una línea fina; como mucho dos botones. Entregables: «Propuesta lista» o «PDF parcial» (con el aviso honesto de anexos que faltan), «Descargar PDF» y «Copiar enlace» solo si ambos existen; sin enlace, solo el error accionable real. Escáner: como mucho dos filas (nombre ↔ `US$ 96.50` / `Sin precio`) y el botón dominante «Revisar N equipos» («Revisar los N equipos» con más de dos, «Revisar ficha»), que abre un detalle controlado con el PDF, el proveedor, la evidencia (página y cita), el estado de cada fila y la fila sin precio bloqueada con su error; nunca aplica. El foco entra al detalle y vuelve al botón al cerrarlo (también con Escape, que no cierra el panel ni detiene el turno). Estilos en `agentPanels.css`.
- **Aprobación pendiente** (`AgentApprovalCard`): una sola superficie con borde ámbar sutil, «Confirmación pendiente», el cronómetro real desde `createdAt` y «Vale hasta HH:MM»; dentro, la tarjeta de cambio en modo `framed` (sin caja propia, sin la línea de estado ni el chip duplicados y sin la pregunta) con «Rechazar» / «Confirmar» en una fila.
- **Modo voz** (`VoiceModeSheet`): lámina sobre la conversación con «Modo voz» y su reloj con el límite como valor (`0:03 / 3:00`), sin instrucciones; matriz radial de puntos y barras con el nivel REAL del micrófono (AnalyserNode), «Descartar» y un control circular grande para terminar y transcribir.
- **Desplazamiento en móvil**: la ventana no se desplaza nunca (`html[data-mobile-shell]`); solo el registro de la conversación, sin huecos bajo el compositor.

### Contrato de las animaciones de estado (`components/aiStateAnimations.css`)

Muestran solo hechos que la sesión registró (`agentActivity.ts`): «Pensando…» (un solo estado de espera, con o sin pasos previos) / «Generando respuesta…» (`aia-thinking-shimmer`); la herramienta en curso en UNA línea compacta, punto vivo → check verde, con su frase legible (`Leyendo PDF…` → `Lista de precios leída`, `Generando PDF…` → `Propuesta lista`; sin nombres técnicos ni tiempos), el archivo real que lee (`aia-reading-files`) o los términos reales que consulta (`aia-web-search-sources`); los pasos ya terminados encima, sin repetir el activo (`aia-step-timeline`, plegada al terminar con sus duraciones registradas, resumen ≥ 44 px en móvil) y la aprobación pendiente (`aia-agent-approval-card`). Sin región `status` propia dentro del registro: el anuncio accesible es uno solo, fuera de él. Prohibido mostrar el razonamiento interno del modelo o inventar pasos. `--aia-color` sale de `--chat-ember`. Con `prefers-reduced-motion: reduce` todo queda estático; en colores forzados, texto del sistema.

## Do's and Don'ts

### Do:

- **Do** usar los roles del tema para texto, bordes y superficies.
- **Do** conservar etiquetas visibles, foco por teclado y acciones de guardar y descartar.
- **Do** reservar el verde de selección para el ámbito activo y las acciones pertinentes.
- **Do** mantener la lectura compacta de miembros con divisores horizontales y nombres completos.

### Don't:

- **Don't** reutilizar valores oscuros fijos para una superficie que cambia de tema; el asistente sigue el tema claro u oscuro en todas sus superficies.
- **Don't** trasladar la paleta de una empresa al sistema de navegación.
- **Don't** convertir una captura de QA o su contenido sintético en un recurso del producto.
- **Don't** extender estas dimensiones del centro al PDF aprobado.
- **Don't** montar la barra superior ni el cajón móviles en escritorio web o en Electron (allí la portada del asistente es la compacta del panel), ni usar emojis como iconos, degradados de texto, rótulos decorativos sobre encabezados o bordes izquierdos gruesos de adorno en las superficies nuevas.


No canonizado: las etiquetas nativas del selector de archivos en inglés, visibles en las capturas de QA, son una limitación de localización del artefacto, no una regla visual para nuevas superficies. Las capturas de QA no son assets de distribución.

No canonizado en la extensión IA: 10/11px del editor de equipos heredado, observados por detector como tamaños fuera de rampa; no se convierten en pasos aprobados para nuevas pantallas. Las anotaciones de mes del gráfico local usan 11px; ese detalle no amplía la rampa tipográfica global. Tampoco se canonizan contenido ni controles de fixtures QA.

No canonizado en resumen: el texto del selector rápido en tema oscuro (`#d0d7e0`) y la banda de hover del gráfico (`#2a3037`) son variantes locales observadas, no nuevos roles globales; los ticks de (11px) siguen siendo una limitación local de legibilidad del gráfico. Los tamaños de métricas (23px/20px) sí se registran por su uso repetido en cuatro cifras y su adaptación compacta, no para eliminar avisos del detector.

No canonizado en las cuatro extensiones: radios modales locales de (14px), microtexto heredado del editor PDF y el ID de reporte a (11px) no amplían la rampa global. La línea familiar de (3px) es una excepción funcional solicitada expresamente, no un defecto ni una prohibición general.

Las tarjetas de cada familia ocupan una columna y se apilan en orden principal/hijas, sin panel exterior adicional. La sangría permanece en cada hija; familias distintas comparten la cuadrícula existente. El pie del diálogo de ofertas mantiene Cancelar/Guardar visibles mientras se desplazan los campos.
