# Historial de versiones (SolarSim Pro)

Resumen consolidado de notas históricas (v1.2.0 – v2.19.0). Las notas vigentes viven en `release/release-notes-v2.19.1.md`.

## v2.9.4
- **Detener ya detiene.** Al pulsar Detener, el mismo clic volvía a enviar la consulta: la respuesta parecía no parar y en la conversación aparecían mensajes repetidos («Analizar los documentos adjuntos») con el mismo archivo adjunto. Ahora Detener cancela la respuesta y no envía nada más. Afecta al asistente de propuestas y al asistente general. Esc sigue deteniendo igual que antes.
- **Desenlazar arrastrando fuera.** Una propuesta enlazada bajo otra se desenlaza al arrastrarla y soltarla en un espacio vacío del panel de propuestas, como si se sacara de una carpeta. Mientras se arrastra sobre un hueco aparece el aviso «Soltar para desenlazar «…»». Si tenía propuestas enlazadas debajo, se van con ella. Soltarla sobre sí misma, sobre otra propuesta o sobre una carpeta no la desenlaza. Funciona en la vista de tarjetas y en la de lista.
- **API:** solo cambia el número de versión. Sin migración. La variable de entorno `MIN_CLIENT_VERSION` del despliegue no cambia y sigue en 2.9.0.
- **Visor web (Worker)** y **MCP remoto:** solo cambia el número de versión; redesplegarlos es opcional.

## v2.9.3
- **La última propuesta es la última.** La búsqueda de propuestas devolvía los resultados en el orden en que estaban guardados y sin fechas, así que el asistente podía responder con una propuesta antigua. Ahora los ordena de la modificada más recientemente a la más antigua, igual que el servidor, e incluye las fechas de creación y de modificación.
- **Solo las tarjetas que importan.** Antes, cada resultado de una búsqueda se convertía en una tarjeta grande «Abrir propuesta», hasta 12 por respuesta. Ahora una propuesta o un equipo sale como tarjeta solo cuando la respuesta lo nombra: por el código exacto en las propuestas (SP-2026-105 no se confunde con SP-2026-105-V3) y por el modelo en los equipos. Si se nombra una copia o una variante («… (Copia)», «… EU»), sale esa y no la original.
- **Listados compactos para resultados largos.** «Muéstrame mis propuestas» o «los equipos» muestran una lista con una fila por elemento: «Abrir» abre la propuesta y «Ver» despliega la tarjeta del equipo, con su ficha técnica y el acceso al inventario. Se ven seis filas y luego «Ver N más». Cuando la respuesta se centra en una a tres filas, esas salen como tarjetas y el resto queda plegado en «Ver los N resultados de la búsqueda».
- **Equipos sin precio y por tipo.** La auditoría del inventario puede limitarse a un tipo de hallazgo. «¿Qué equipos no tienen precio?» muestra solo esos y la tarjeta indica el filtro. Hasta 60 hallazgos. La búsqueda de equipos también se puede limitar a paneles, inversores o baterías.

## v2.9.2
- **La última propuesta es la última.** La búsqueda de propuestas devolvía los resultados en el orden en que estaban guardados y sin fechas, así que el asistente podía responder con una propuesta antigua. Ahora los ordena de la modificada más recientemente a la más antigua, igual que el servidor, e incluye las fechas de creación y de modificación.
- **Solo las tarjetas que importan.** Antes, cada resultado de una búsqueda se convertía en una tarjeta grande «Abrir propuesta», hasta 12 por respuesta. Ahora una propuesta o un equipo sale como tarjeta solo cuando la respuesta lo nombra: por el código exacto en las propuestas (SP-2026-105 no se confunde con SP-2026-105-V3) y por el modelo en los equipos. Si se nombra una copia o una variante («… (Copia)», «… EU»), sale esa y no la original.
- **Listados compactos para resultados largos.** «Muéstrame mis propuestas» o «los equipos» muestran una lista con una fila por elemento: «Abrir» abre la propuesta y «Ver» despliega la tarjeta del equipo, con su ficha técnica y el acceso al inventario. Se ven seis filas y luego «Ver N más». Cuando la respuesta se centra en una a tres filas, esas salen como tarjetas y el resto queda plegado en «Ver los N resultados de la búsqueda».
- **Equipos sin precio y por tipo.** La auditoría del inventario puede limitarse a un tipo de hallazgo. «¿Qué equipos no tienen precio?» muestra solo esos y la tarjeta indica el filtro. Hasta 60 hallazgos. La búsqueda de equipos también se puede limitar a paneles, inversores o baterías.

## v2.9.1
- **El tooltip ⓘ se cierra al desplazar el panel o redimensionar la ventana.** Si se había abierto con el puntero, el tooltip seguía abierto al desplazar el panel y tapaba otros controles hasta mover el ratón. Ahora se cierra. Si el ⓘ tiene el foco del teclado, el tooltip lo sigue mientras esté a la vista. Redimensionar la ventana lo cierra siempre, y desplazar otro contenedor de la ventana no lo afecta.
- **Escape dentro de un diálogo cierra solo el diálogo.** Pulsar Escape con el diálogo de ofertas abierto cerraba también Ajustes, y la confirmación «Descartar oferta» aparecía sobre la pantalla principal. Ahora Escape cierra primero el diálogo abierto, y Ajustes solo se cierra con un Escape fuera de cualquier diálogo.
- **Genérico creado desde una propuesta.** Al responder «Usar» a «¿Usar como precio genérico?», el genérico guarda ahora su moneda y su precio original (USD). El historial de precios los muestra igual que en los genéricos que vienen de una oferta.
- **Id de los equipos nuevos.** Un equipo nuevo guardado como batería o inversor llevaba en el id el prefijo de panel (`eq-panel-…`), porque el editor empieza con ese tipo. Ahora el prefijo sigue el tipo final (`eq-battery-…`, `eq-inverter-…`). Los ids de los equipos existentes no cambian.

## v2.9.0
- **Precio genérico.** Es el precio de referencia de un equipo cuando no hay oferta de proveedor. Se ve en el inventario del catálogo («Genérico US$ X») y en la cabecera del modal de ofertas, donde se puede asignar, cambiar o quitar. También funciona con los equipos de referencia. Quitarlo devuelve el genérico anterior.
- **Al guardar una oferta** con un precio distinto del genérico, el modal de ofertas, la administración de proveedores y el editor del equipo ofrecen en una línea discreta usar ese precio como genérico o cambiarlo. Cambiar solo el stock, el SKU o las notas no pregunta nada.
- **Importación de catálogos de precios con IA:** la tabla de revisión tiene la columna «Actualizar genérico».
- **En una propuesta**, al escribir a mano el precio de un equipo que no tiene genérico, la app pregunta «¿Usar como precio genérico? Usar · No». La pregunta aparece al pulsar Enter o al salir del campo, no en cada tecla. Ese precio queda en el historial con la propuesta, y cada propuesta guarda un solo registro por equipo.

## v2.8.3
- **Abrir propuestas sin tirones.** Desde la 2.8.2, al abrir una propuesta los gráficos tardaban en aparecer y la app daba tirones. La causa era el guardado local: cada cambio, como abrir una propuesta, volvía a escribir de una vez todo el almacenamiento de la app, con los logos copiados en cada propuesta. En una instalación con muchos datos eso bloqueaba la pantalla entre 0.3 y 0.6 s.
- El espacio de trabajo activo ya no se guarda dos veces. Al abrir la app se elimina la copia que dejó la 2.8.2.
- Un ciclo de sincronización sin cambios ya no escribe nada. Antes eran dos escrituras completas cada 15 s.
- Cada logo y cada miniatura se guarda una sola vez en el equipo. En memoria y en el PDF todo sigue igual. Los datos de versiones anteriores se cargan sin cambios y se reescriben en el formato nuevo.

## v2.8.2
- **SIE-007 con precio tecleado, de factura o con la fila de otra tarifa.** La propuesta se factura a precio único con el mismo neteo kWh contra kWh, arrastre del crédito, cargo por uso de la red y liquidación anual del remanente que la facturación por bloques. Antes el excedente se pagaba al precio de venta: una propuesta sobredimensionada podía mostrar el mismo retorno que en el régimen anterior.
- **El régimen anterior no cambia.** Las propuestas en «Retención % (anterior)» dan exactamente las mismas cifras.
- **Cambio de tarifa o distribuidora desde el asistente o los agentes.** Si el precio era el de referencia, la propuesta toma el precio y la fila de bloques de la tarifa nueva, como ya hacía el panel de parámetros. Si el precio se tecleó o salió de una factura, se conserva y se suelta la fila de la tarifa anterior. Antes una copia que pasaba de BTS-2 a BTS-1 se quedaba con la fila y el precio de BTS-2. Las propuestas guardadas así se corrigen al volver a elegir la tarifa o con «Aplicar tarifa oficial».
- **Sistemas que no recuperan la inversión.** El payback muestra «No se recupera» y la TIR «No aplica» en la app, el PDF (resumen ejecutivo, retorno y flujo de caja) y el visor web, en lugar de «25 años» y una TIR sin sentido. La TIR se calcula ahora desde 0 % hacia afuera, de modo que un flujo final negativo (por ejemplo, el reemplazo de baterías) ya no la anula.

## v2.8.1
- **Pantalla dividida.** La ventana admite ahora 640 × 480 como tamaño mínimo (antes 1024 × 700). Cabe en media pantalla desde monitores de 1280 px y en un cuadrante de 1080p, así que el sistema puede acoplarla a un lado.
- **Atajos de teclado del sistema.** Funcionan los atajos propios de cada escritorio: en Windows, Win + ← / → para acoplar a media pantalla, Win + ↑ / ↓ para cuadrantes y Snap Layouts (Win + Z); en GNOME y KDE, Super + ← / → (y los cuadrantes de KDE con Super + ↑ / ↓ tras acoplar). Antes el tamaño mínimo impedía que el gestor de ventanas encogiera la app.
- **Escalado de pantalla.** Los tamaños se miden en píxeles lógicos. Con escalado alto (por ejemplo, 1080p al 175 % o al 200 %), media pantalla mide menos de 640 px lógicos y el sistema no puede acoplar la app a un lado. En ese caso basta con bajar el escalado o usar un monitor más ancho.
- **Simulador en ventanas estrechas.** El panel de parámetros cede espacio hasta un 40 % del ancho (mínimo 280 px) cuando la ventana es estrecha y conserva el ancho elegido en ventanas amplias. Al arrastrar su borde, este sigue al cursor (antes saltaba el ancho del dock de iconos). Las pestañas usan nombres cortos (Energía, Cotización, Retorno) por debajo de 1280 px, Deshacer y Rehacer quedan siempre visibles y las tarjetas de resumen de Energía, Cotización y Retorno se reparten según el espacio real del panel.

## v2.8.0
- **Régimen por propuesta.** Las propuestas nuevas usan el régimen SIE-007-2026: se acredita todo lo que el sistema inyecta y se descuenta el cargo por uso de la red por kWh inyectado, con el valor de fábrica de cada distribuidora. Las propuestas anteriores siguen en el régimen anterior (retención de la exportación) con las mismas cifras de siempre.
- **Facturación por bloques.** Con la tarifa de referencia (BTS-1/BTS-2), el ahorro mensual es la factura sin sistema menos la factura con sistema: energía por bloques (con 701 kWh o más, todos los kWh al cuarto rango), cargo fijo por rango, neteo kWh contra kWh con arrastre del crédito y liquidación anual del crédito sobrante.
- **Desglose en el dock.** La sección de tarifas muestra el método de valoración vigente y la factura mensual promedio sin y con sistema (cargo fijo, energía, cargo por uso de red, total). El precio de liquidación anual del crédito se puede editar.
- **Postura provisional.** Varios supuestos no se han verificado con facturas reales y se muestran como «estimado, no verificado»: son conservadores y configurables. Cuando haya facturas que los confirmen se ajustarán.

## v2.7.4
- Cada ítem extra del simulador tiene un nuevo interruptor, «Oculto en factura». Sirve, por ejemplo, para una comisión.
- Un ítem oculto se sigue cobrando: el subtotal, el ITBIS, el margen, los descuentos, la Ley 57-07, el total y el precio por watt no cambian.
- Lo único que cambia es que el ítem no aparece como fila en «Equipos y materiales», ni en el PDF ni en el visor web compartido.
- La revisión comercial de la IA y la matriz de costos interna siguen mostrando el ítem, con la marca de oculto.

## v2.7.3
- El precio de la factura se ve completo. Antes, el aviso «Oficial $0.104» ocupaba casi todo el campo y un valor como 0.2213 quedaba recortado en «0.», como si la IA no lo hubiera aplicado.
- Se puede escribir el precio a mano: al borrar el campo ya no reaparece el 0 delante (antes «0.185» quedaba «00.185»). La corrección vale para todos los campos numéricos del dock.
- La tarifa oficial pasa a un desplegable dentro del mismo campo: la flecha (con punto ámbar si el precio difiere) abre «Aplicar tarifa oficial» con su valor, y muestra «✓ Tarifa oficial aplicada» cuando ya coincide. Funciona con ratón y con teclado.
- Electron 44.9.3 (último parche de la rama 44), electron-builder 26.18, electron-updater 6.8.11 y SDK de MCP 1.32.2.

## v2.7.2
- La energía útil y la autonomía del banco se calculan en un único módulo; la simulación, las finanzas, el PDF y la vista previa del dock usan el mismo resultado.
- Un banco con «Sí batería» pero sin capacidad (0 kWh) se trata como «sin almacenamiento» en todas partes. Antes el PDF mostraba una autonomía calculada con una sola batería que la simulación no usaba.
- Tasa de cambio, pérdidas, inflación, descuento, vida útil, cobertura, retención, vigencia, degradación, reemplazo de batería, $/W, margen y mano de obra salen de una sola tabla de reglas con su rango válido.
- Los ajustes del usuario siguen definiendo los valores de los proyectos nuevos. Si a una propuesta guardada le falta un supuesto, se usa el valor fijo del sistema, igual en todos los equipos y en la propuesta web.

## v2.7.1
- Los selectores del dock (estilo del dock, tema claro/oscuro, provincia…) usan un menú desplegable propio en lugar del selector nativo del sistema.
- La flecha del campo abre el menú; se maneja con el teclado (flechas, Inicio, Fin, Enter, Esc) y se busca escribiendo las primeras letras.
- Cada provincia muestra su HSP (horas solar pico) a la derecha de su nombre.
- El menú se dibuja sobre el resto de la pantalla, no se corta dentro de las secciones plegables y se voltea hacia arriba si abajo no hay espacio.

## v2.7.0
- Nuevo dock de parámetros con secciones plegables: Proyecto y cliente, Tarifas, Equipamiento y batería, Costos y margen, y Finanzas. Avanzado queda plegado, "Colapsar todo" solo actúa cuando todas las secciones están abiertas y las cantidades son enteras.
- Los equipos se editan con una lista de grupos (varios modelos de panel, inversor y batería).
- Los valores por defecto viven en un solo módulo compartido por el motor, el almacén y la interfaz.
- Las categorías de Ajustes se alinean con las secciones del dock.

## v2.6.1
- Una sola regla de margen e ITBIS para artículos adicionales en el motor, la interfaz y el visor web. Los artículos adicionales llevan el margen del proyecto salvo que se desactive explícitamente; el total por precio directo ($/W) y el subtotal antes de impuestos dejan de tratarlos como "sin margen". Los totales a pagar en modo matriz de costos no cambian.
- El visor web recalcula el ITBIS de artículos no exonerados en enlaces publicados antes de que el resumen lo incluyera, con las mismas reglas del motor.
- El resumen ejecutivo usa la base de equipos de Ley 57-07 que calcula el motor.
- Las casillas de revisión de propuestas generadas por IA muestran los valores predeterminados del motor.

## v2.6.0
- Resumen renovado con información técnica, energética, financiera e historial de la propuesta.
- Familias de propuestas con principal e hijas, acento de color y sangría. Las copias nuevas quedan relacionadas con la original; las existentes pueden enlazarse mediante menú contextual o arrastre con espera. Clic derecho o Shift+F10 permite organizar el grupo.
- Un estado comercial actual y múltiples reportes históricos con identificador, fecha y autor. Los reportes anteriores se pueden expandir; registrar un antecedente no obliga a cambiar el estado actual.
- Filtros y resultados por responsable basados en el estado actual. Los importes representan cotizaciones, no ingresos cobrados.

## v2.5.1
- Activar BESS en una copia de una propuesta de inyección guarda una cantidad real positiva; el campo y el cálculo usan el mismo valor.
- Aplicar ofertas de proveedores actualiza el grupo principal en proyectos con múltiples modelos, incluidos capacidad y DoD de baterías.
- Cambiar una oferta invalida totales manuales antiguos para que costos y precio final se recalculen de forma coherente.
- Regresiones adicionales verifican la diferencia entre recargo sobre costo y margen sobre venta, incluido un recargo explícito de cero.

## v2.5.0
- Texto y documentos en una conversación con memoria mientras preparas el borrador; puedes preguntar, aclarar datos y solicitar cambios antes de crear o actualizar.
- Vista de pantalla completa con el dock principal reutilizado, sin cabecera exterior ni contadores innecesarios. Conversación redimensionable por arrastre o teclado, burbujas de usuario y respuestas del asistente.
- Revisión por pestañas de consumo y diseño, equipos, cotización, cliente y tarifa. Conserva gráficos mensuales, doce consumos editables y dimensionamiento ajustable.
- Selección de varios modelos de paneles, inversores y baterías desde el inventario. Mejor reconocimiento de nombres aproximados de la misma marca y capacidad, sin confundir modelos técnicamente distintos.

## v2.3.2
- El logotipo elegido para portada y cabecera se conserva al cambiar el nombre de la empresa. La vista previa del editor muestra la misma imagen que la propuesta.
- La plantilla permanente guarda los datos y textos de la empresa emisora, incluyendo pie de página, teléfono, enlaces y logos. Las nuevas propuestas manuales y desde factura IA los heredan sin sobrescribirlos con el perfil de empresa.
- Las plantillas se mantienen entre sesiones y separadas por empresa y organización; no copian los datos particulares del cliente ni los anexos de una cotización anterior. Los documentos existentes conservan su contenido.

## v2.3.1
- Evita perder la sesión ante desconexiones o errores transitorios y corrige carreras durante la renovación del token.
- Conserva borradores al reautenticar en la misma organización y protege el perfil compartido mediante control de versiones.
- Separa el historial de propuestas web por servidor y organización; conserva registros antiguos sin pertenencia demostrada en cuarentena.
- Corrige respuestas tardías del diálogo de publicación, enlaces HTTPS y legibilidad en modo claro.

## v2.3.0
- **Centro Empresarial y Multi-Organización**: Aislamiento estricto por inquilino, cambio dinámico de organización activa, gestión de miembros del equipo e invitaciones con roles RBAC (ADMIN, EDITOR, VIEWER).
- **Autenticación e Invalidación Segura**: Monotonicidad estricta de `sessionGeneration`/`sessionEpoch`, descarte seguro de peticiones anteriores ante expiración de sesión, protección contra bucles 401, y preservación íntegra de proyectos, borradores, carpetas, catálogos y colas offline. Distinción explícita entre sesión activa e identidad recordada.
- **Visor Web de Propuestas (Cloudflare Worker)**: Desglose financiero transparente, soporte completo para proyectos con equipos multimodelo (paneles e inversores en paralelo), descripción técnica limpia sin textos duplicados y retrocompatibilidad total con propuestas existentes.
- **Dossier Ejecutivo PDF**: Alineación de métricas en la cápsula 02 de inversores y conexión, maquetación A4 estable sin desbordamientos y conservación estricta de los contratos de cálculo fotovoltaico y financiero.

## v2.3.0-beta.1
# SolarSim Pro 2.3.0-beta.1

## v2.2.1
- Electron 44.5.1 y electron-builder 26.15.3; dependencias compatibles actualizadas con lockfiles reproducibles.
- Conflictos persistentes que se pueden reabrir desde tarjetas y filas, comparación legible y conservación de una copia antes de resolver.
- Recuperación de confirmaciones antiguas de la API sin duplicar propuestas; autor de cambios solo cuando se conoce.
- Menú y Ajustes reorganizados, vista compacta de documentos y proyección física opcional.

## v2.19.0
- **Iniciar sesión es obligatorio.** La primera vez hace falta conexión; después se puede trabajar sin ella con la última cuenta usada en el equipo.
- **«Cuentas del equipo».** Un administrador crea cuentas, cambia roles, restablece contraseñas y suspende o reactiva accesos. Cada persona edita sus datos y cambia su contraseña en «Mi cuenta».
- **Contraseña temporal.** Quien recibe una cuenta nueva o un restablecimiento entra con una contraseña temporal y debe crear la suya, con conexión, antes de continuar.
- **Cerrar sesión avisa de lo pendiente.** Si queda algo sin subir, SolarSim dice cuánto y permite sincronizarlo o conservarlo en el equipo. Lo que una persona dejó sin subir solo se sube con su propia cuenta.

## v2.18.0
- **Precio junto al equipo.** Cada panel, inversor y batería muestra `cantidad × precio c/u` y, debajo, su proveedor o «Genérico ⓘ» con «+ prov.».
- **Secciones renombradas:** «Equipos y precios» (antes «Equipamiento») y «Margen y mano de obra» (antes «Costos y margen»), que queda en fijación de precio, tasa, mano de obra y margen.
- **Sin vistas previas en el dock.** Las cifras de resultados pasan al visor (ver abajo).
- **«Incluir batería»** es ahora un interruptor en el encabezado de Baterías.

## v2.17.1
- **Hasta 8 archivos por mensaje** (antes 3).
- **Recuerda los archivos de la conversación.** Puedes pedirle que anexe o consulte un documento que enviaste antes, sin adjuntarlo otra vez.
- **Lee las notas de fichas e imágenes**, incluidas anotaciones a mano y tablas, también varios mensajes después.
- **Montos en pesos.** Si dices «la tarifa es 23 pesos el kWh», la app lo convierte con la tasa de la propuesta y muestra la cuenta. Vale también para equipos, mano de obra, extras y descuentos fijos.

## v2.17.0
- **Eliges el proveedor en Ajustes → IA.** Google Gemini sigue siendo el predeterminado. Al cambiar a Anthropic Claude puedes elegir el modelo; el inicial es Sonnet 5.5.
- **Una clave por proveedor.** Un administrador guarda la clave de Claude de la empresa igual que la de Gemini, o cada persona usa la de su dispositivo. La app avisa si pegas la clave de un proveedor en el otro.
- **Mismo asistente y mismos escáneres.** Claude lee facturas, listas de precios, fichas técnicas y tarifas, y pide las mismas confirmaciones.
- **Las notas de voz siguen en Gemini**, porque Claude no acepta audio. Con Claude activo hace falta también una clave de Gemini para usarlas.

## v2.16.0
- **Una sola clave para todos.** Un administrador la guarda en **Ajustes → IA** y todo el equipo usa el asistente y los escáneres en escritorio, web y móvil sin escribir ninguna clave.
- **Solo los administradores pueden verla.** Se guarda cifrada en el servidor y no llega a los equipos de los demás.
- **Sin clave de empresa, todo sigue igual.** Cada persona usa la clave guardada en su dispositivo. También sirve de respaldo si el servidor no responde.
- **Pantalla mejor aprovechada.** Elementos más pequeños, compositor del chat de una sola fila e inicio que cabe sin desplazarse, con las acciones rápidas a la vista.

## v2.15.0
- **Plataforma web completa.** Misma interfaz y motor que escritorio a partir de 1024 px, y shell móvil dedicado por debajo de 1024 px con el asistente como pantalla principal, barra superior, cajón de navegación y vistas mobile-first para Ajustes (en dos niveles), Propuestas, Simulador, PDF, Cotizaciones, Clientes, Empresa y Papelera.
- **Cambio de ancho sin pérdidas.** Cruzar 1024 px conserva la conversación del asistente, el borrador y la propuesta activa sin remontar el panel.
- **Nuevo lenguaje visual y navegación autorizada.** El asistente puede navegar entre vistas y abrir propuestas; en móvil alterna entre el chat y la vista solicitada sin perder el hilo.
- **Entregables reales y escáner con evidencia.** `get_proposal_deliverables` genera el PDF fusionado real (avisando si falta algún anexo) y consulta el enlace publicado; `publish_proposal_link` siempre pide confirmación. El escáner de listas de precios/fichas muestra evidencia por fila, conserva una vez los equipos `CONSULTAR` sin precio y pide confirmación antes de escribir en el catálogo.

## v2.14.1
- **Sin pausa periódica.** Con la sesión iniciada, la sincronización automática revisa el servidor cada 15 segundos. Aunque no hubiera ningún cambio, la app volvía a guardar todos tus datos locales en cada revisión, y eso detenía la ventana un momento: unos milisegundos con pocos datos y de 45 a 100 ms con unos 8 MB. Ahora una revisión sin cambios no guarda nada.
- Venía de la 2.9.0 (precios genéricos) y la 2.10.0 (cotizaciones), no solo de las últimas versiones. Se nota más cuantas más propuestas, cotizaciones y precios guardes en el equipo.
- Los cambios reales siguen llegando igual: ediciones y borrados de cotizaciones, plantillas y firmas, precios genéricos y propuestas, y el cambio de cuenta u organización.
- **Solo cliente.** Sin migración; la API, el visor web y el MCP remoto no se redespliegan. `MIN_CLIENT_VERSION` sigue en 2.9.0.

## v2.14.0
- **Sin falsos errores.** Si una herramienta falla y el asistente la repite con éxito en el mismo turno, ya no aparece la tarjeta de error ni «Sin completar»: el paso se lee «reintentado».
- **No inventa equipos.** Si pides un equipo que no está en el catálogo, el asistente lo dice y propone el más cercano del catálogo en una tarjeta con **Confirmar** y **Rechazar** (responder «sí» también confirma). Siempre pide confirmación, incluso con el modo sin confirmación.
- **Precio genérico.** Cuando le dictas un precio (o viene en tu hoja) para un equipo del catálogo que no tiene ofertas de proveedor, lo guarda también como **precio genérico** de ese equipo: lo añade o lo actualiza, y lo avisa. Deshacer el cambio lo anula. Requiere sesión iniciada.
- **Notas de voz.** El mensaje tiene un micrófono: grabas hasta 3 minutos, Gemini transcribe y el texto queda en el mensaje para que lo revises antes de enviarlo.

## v2.13.0
- El historial ahora es **por proveedor**. Cada cambio de una oferta queda registrado con su proveedor y su moneda; cambiar el monto en RD$ también cuenta, aunque el valor en USD no cambie.
- Una **gráfica de evolución** muestra una línea por proveedor con color fijo, «Propuestas y otros», y el precio genérico en ámbar como escalón.
- **Filtros**:
- periodo: 30 días, 90 días, 6 meses, 1 año, todo o personalizado;

## v2.12.3
- **Santiago Rodríguez ya no toma los datos de Santiago.** Al buscar la provincia, la app tomaba la primera coincidencia parcial, y «Santiago» aparece antes en la lista. Ahora busca primero el nombre exacto, con o sin tildes. Santiago Rodríguez pasa de 5.47 a 5.67 horas sol pico diarias de promedio, cerca de un 3.5 % más de producción anual estimada con las mismas pérdidas.
- Las demás provincias, los municipios conocidos (alias) y el valor por defecto se resuelven igual que antes. Los valores de irradiación no cambian.
- Las propuestas de Santiago Rodríguez ya guardadas toman la irradiación correcta al recalcularse. Las que usan irradiación personalizada no cambian.
- **Solo cliente.** Sin migración; la API, el visor web y el MCP remoto no se redespliegan. `MIN_CLIENT_VERSION` sigue en 2.9.0.

## v2.12.2
- **Totales sin «USD» repetido.** Una nota pequeña indica que los precios están en dólares estadounidenses; las líneas ya no repiten «(USD)» ni «US$».
- **Sin «Sub-total sin ITBIS».** El recuadro empieza en el total general.
- **«Total si califica Ley 57-07»** con un nombre más corto y fondo verde claro.
- Se quitó la nota del 40 % bajo «Incentivos de Ley 57-07»; la tabla ya lo muestra.

## v2.12.1
- **Equipos fuera del catálogo.** Una batería, inversor o panel que no está en el catálogo (p. ej. de una hoja de precios) se carga con su nombre, su magnitud y el precio de la hoja, sin errores intermedios. El equipo queda como modelo escrito a mano, sin la oferta del modelo que reemplaza.
- **Listas de equipos completas.** Cuando el asistente reescribe una lista entera de equipos, cada fila nueva recibe su identificador y la batería conserva sus valores por defecto (profundidad de descarga y eficiencia).
- **Avisos del resultado final.** Los avisos de «precio genérico» o «queda sin precio» ya no aparecen para un equipo al que el mismo cambio le puso el precio de tu hoja.
- **Anexar la factura en imagen.** La factura o ficha adjuntada como imagen (PNG o JPEG) se anexa a la propuesta como una página PDF también cuando el asistente la usa en un turno posterior. Los archivos del chat tienen identificadores cortos; si el asistente pide uno que no existe, recibe la lista de los disponibles y se corrige solo.

## v2.12.0
- El selector del simulador (módulos, inversores, baterías) usa filas de dos líneas: nombre, potencia y tipo (híbrido, inyección, split-phase, trifásico, bifacial…). Se quitan los datos que no ayudan a elegir.
- Cada fila muestra el **precio**. Tocarlo abre los proveedores y demás precios del equipo; sin precio, el botón dice «Agregar precio». Reemplaza al antiguo «+ Prov.».
- Un equipo que solo tiene **precio genérico** lo muestra en ámbar con un ⓘ («precio genérico, sin proveedor»), en el selector y en el Catálogo de equipos, que antes decía «Sin precio disponible».
- Flechas, Enter y Escape funcionan en la lista; los chips de marca ya no se recortan.

## v2.11.1
- Si el precio de un equipo está en tu hoja o imagen adjunta, o se lo dices, el asistente lo aplica al momento, con deshacer. Sin precio en la hoja usa la oferta de proveedor del catálogo; sin oferta, el precio genérico (señalado como «precio genérico, sin proveedor»); sin ninguno, te pregunta el costo.
- Si prefieres confirmar los precios que escribe a mano, elige «Confirmar solo precios escritos a mano» en Ajustes → Agentes. Viene apagado.
- Cambiar a mano el modelo de un equipo que ya tiene precio sigue pidiendo confirmación, porque ese precio dejaría de corresponder al equipo. Elegir otro modelo del catálogo no pregunta: trae su propio precio.
- Con una hoja de varios equipos (por ejemplo dos modelos de inversor), el asistente pasa todas las filas con su cantidad y su precio.

## v2.11.0
- **Está en todas partes.** El botón «Asistente» (abajo a la derecha) aparece en Inicio, el simulador, el resumen, la vista previa del PDF, Clientes, Empresas y Cotizaciones. Donde cabe, se acopla como una columna a la derecha sin tapar los resultados; si no cabe (ventana estrecha, pantalla dividida, Inicio), flota. Se puede arrastrar su borde para cambiar el ancho.
- **Viene encendido.** Para usarlo hace falta la clave de Google Gemini en Ajustes → IA, como antes. Sin clave no molesta: el panel avisa con discreción y lleva a Ajustes. Se puede apagar en Ajustes → Funciones de la aplicación.
- **Las tres entradas de antes llevan aquí.** El menú de IA, «Crear con el asistente de IA» en Nueva simulación y «Autocompletar con factura» en la pestaña Energía abren el asistente; ya no se abre la ventana antigua.
- Escribe **«Crea una propuesta»** desde Inicio y el asistente la crea, la abre en el simulador y te dice qué supuso. Sin datos, nace con un **consumo de 1.000 kWh al mes marcado como estimado** (lo dice un aviso discreto en la pestaña Energía hasta que escribas un mes real), la tarifa de referencia de la distribuidora, equipos del catálogo con el precio de su oferta y el sistema ya dimensionado.

## v2.10.2
- Cada adjunto tiene dos destinos que se pueden combinar: **«Dentro del PDF»** (se añade completo al final del PDF) y **«Archivo aparte en el correo»** (va como archivo suelto para adjuntarlo a mano). Al menos uno queda marcado; para no enviarlo, se quita el adjunto. Cada grupo resume cuántos van a cada lado, por ejemplo «2 en el PDF · 1 aparte».
- **Vista previa del PDF:** después de la cotización aparece una página de referencia por cada adjunto que va dentro, «Anexo 1 de N», con título, archivo, páginas y miniatura, marcada «Se añadirá completo al exportar». Esas páginas no van al PDF descargado: ahí se añade el archivo real.
- **Correo:** la lista de archivos muestra el PDF con «incluye N adjuntos» y, aparte, los marcados para el correo.
- La pestaña nueva **«Costos»** muestra la misma tabla interna de costos e ingresos del simulador: productos, precios unitarios y totales e ITBIS en USD, RD$ o ambos, precio neto, total neto, venta, precio por kWp, margen y ganancia proyectada. Cambiar la moneda no modifica la propuesta.

## v2.10.1
- **Total e ITBIS iguales a los de la propuesta.** Con descuentos y líneas con ITBIS a la vez, el borrador quedaba por debajo del total de la propuesta, a veces por cientos de dólares. Ahora el descuento se aplica a la parte sin ITBIS, igual que en la propuesta: primero a la línea del sistema y, si no cabe, a los extras sin ITBIS. Debajo de cada línea rebajada aparece «Incluye descuento: … −US$ X», así que el descuento sigue a la vista. Solo si el descuento no cabe en ninguna línea sin ITBIS, el sobrante se descuenta de todo el documento y el diálogo avisa de la diferencia exacta.
- Las filas descriptivas sin cantidad ya no muestran «0» en el detalle del catálogo ni en el editor.
- **«Ver propuesta»** abre la propuesta en un panel de solo lectura junto al formulario, con un separador para ajustar el ancho. Tiene tres pestañas: «Resumen», «Documento» con las páginas del PDF de la propuesta, y «Parámetros» con consumo, tarifa, equipos y datos financieros. Mirarla no cambia nada de la propuesta.
- **«Abrir propuesta»** la abre completa y deja un botón «Volver a COT-…» que regresa al editor en la misma pestaña.

## v2.10.0
- **Catálogo.** Botón «Cotizaciones» en la barra lateral. Vistas por estado (borrador, emitida, aceptada, vencida, rechazada, anulada), carpetas, indicadores en RD$, búsqueda y filtro por moneda. La lista lleva el número resaltado y el estado al final de cada fila; el detalle de la derecha se desplaza por dentro y ofrece editar, duplicar y cambiar de estado.
- **Número.** `COT-AAAA-NNNN`, único por organización y año, lo asigna la API al publicar por primera vez. Sin sesión, la numeración es local.
- **Editor con vista previa en vivo.** Datos del documento, emisor, cliente y propuesta de origen, ítems, descuentos globales y notas. Los ítems son una tabla de una fila por línea con totales al pie; «…» abre unidad, descuento y acciones. Se añaden ítems libres, líneas descriptivas (no suman) y equipos del catálogo con el precio de su oferta y el margen, o con el precio genérico si no hay oferta.
- **Moneda.** RD$ o US$ con la tasa del documento; cambiar de moneda convierte los importes tras confirmarlo. El ITBIS se calcula sobre la base gravada después de los descuentos.

## v2.1.5
* **Eliminación Definitiva de Números Fantasma**: Se erradicó por completo el fallback forzado al número institucional (`809-378-6590`) y números ficticios base (`+1 (809) 000-0000` / `809-555-0199`).
* **Comportamiento Vacío Garantizado**: Al crear un nuevo proyecto o borrar el teléfono del cliente, el campo se mantiene estrictamente vacío de forma permanente en lugar de restaurar números automáticos.
* **Sincronización Bidireccional Automática**: Modificar el teléfono o la persona de contacto en cualquier sección (Simulador, Modal de Datos o Preview interactiva) sincroniza al instante el modelo de datos de simulación (`client`) y la personalización del documento (`customization`).
* **Sección 1 (Proyecto y Cliente)**: Nuevos campos nativos para:

## v2.0.0
* **Borrado Suave (*Soft-Delete*) con Retención de 30 Días**: Protección absoluta contra eliminaciones accidentales. Los proyectos eliminados conservan sus metadatos de auditoría (`deletedAt`, `deletedBy`) durante 30 días antes de su purga física.
* **Modo Solo Lectura con Protección de Estado**: Los proyectos en papelera pueden abrirse y explorarse tanto en el Simulador como en el Visor PDF en modo lectura protegida, con un banner ámbar superior que impide modificaciones involuntarias.
* **Restauración y Vaciado Masivo**: Acciones directas para restaurar proyectos individuales al catálogo activo, realizar eliminación definitiva física o vaciar la papelera por completo.
* **Acceso Dual & Drag-and-Drop**: Acceso instantáneo desde el nuevo botón con badge reactivo en el Dock vertical y como carpeta especial en el árbol lateral del Dashboard con soporte para arrastrar y soltar proyectos.

## v1.6.0
- **Conectividad Segura y Centralizada**: Toda la sincronización de proyectos y catálogo de equipos ahora opera exclusivamente bajo `https://solarsim.electsun.net` mediante Cloudflare Zero Trust Tunnel y Caddy Reverse Proxy.
- **Auto-Migración Transparente**: Detección y migración automática de endpoints locales heredados al rehidratar el almacenamiento local.
- **Monitoreo y Salud del Servicio**: Verificación de conectividad en tiempo real de base de datos PostgreSQL y API REST.
- **Custom Domain en Cloudflare Workers**: Las propuestas compartidas ahora se publican bajo el dominio oficial de marca `https://propuesta.electsun.net/p/:id`.

## v1.5.0
- **Desacoplamiento Completo**: Reescritura y modularización de la barra lateral de parámetros y el panel de pestañas de análisis en componentes independientes y de alto rendimiento:
- `ClientParamsSection`, `RatesParamsSection`, `EquipmentParamsSection`, `PricingParamsSection`, `FinancialsParamsSection`.
- `EnergyAnalysisTab`, `QuotationEquipmentsTab`, `FinancialReturnTab`.
- **Rendimiento React**: Eliminación de re-renderizados innecesarios y optimización de estado global Zustand.

## v1.4.1
* **Informe Maestro**: Generado y documentado en el informe histórico de auditoría (sustituido por `docs/ANALISIS_TECNICO_2026-10-03.md`) cubriendo las 5 dimensiones arquitectónicas del sistema.
* **Sanitización en Electron IPC (`pkexec`)**: Validación estricta y saneamiento de versiones y tipos de paquetes en `install-linux-package` para prevenir vulnerabilidades de inyección en comandos con privilegios elevados.
* **Tipado Estricto**: Eliminación de tipos `any` en `window.electronAPI` y reemplazo por interfaces fuertemente tipadas (`ExtractedInvoiceData`, `GeminiModelInfo`, `UpdateInfo`).
* **Base Estricta de Equipos Renovables**: El crédito fiscal del 40% sobre el Impuesto Sobre la Renta (ISR) ahora aplica exclusivamente sobre el valor de los equipos fotovoltaicos y de almacenamiento (paneles, inversores y baterías), deduciendo formalmente el costo de mano de obra y materiales.

## v1.4.0
- **Margen Comercial Libre (%)**: Nuevo control numérico libre donde puedes escribir cualquier porcentaje personalizado (ej. `1%`, `7.5%`, `22%`, `70%`, etc.), con botones rápidos de 1-clic `[ 10% ] [ 15% ] [ 20% ] [ 25% ] [ 30% ] [ 35% ]`.
- **Desglose en Vivo de 3 Columnas**:
- 📦 **Costo Base**: Costo neto de equipos y mano de obra por Wp (`$/Wp`).
- 💰 **Tu Ganancia**: Utilidad comercial directa por Wp (`+$/Wp`).

## v1.3.9
- **Nuevo Emblema Oficial Transparente**: Se integró el logotipo oficial transparente de **Electsun** (emblema con la 'E' y patrón solar degradado en tonos cálidos).
- **Consistencia Visual Global**:
- Encabezado principal de la aplicación (`Header.tsx`).
- Modal de configuración de nuevo proyecto (`NewProjectModal.tsx`).

## v1.3.8
* **Identidad de Software**: Integración del logotipo oficial rediseñado para la división de ingeniería y desarrollo de software (*Electsun Software Team*).
* **Diseño Plano y Minimalista**: Fondo gris oscuro plano (`#18181b`) con el logotipo en gran formato y una barra de carga sobria y elegante con contador porcentual.
* **Transición Fluida**: Animación de arranque de ~2.4 segundos con desvanecimiento limpio (*fade-out*) directo a la plataforma de simulación.
* **Página 3 (Quiénes Somos & Servicios)**:

## v1.3.5
* **Extracción Multimodal de Facturas EDES (PDF / PNG / JPG / WebP)**:
* Sube la factura eléctrica de cualquier distribuidora (**EDEESTE, EDESUR, EDENORTE, CEPM**) y la IA extraerá de forma automática todos los datos clave en segundos.
* **Soporte de Modelos Google Gemini**:
* Integración con la API de Google AI Studio con soporte para **Gemini 2.0 Flash**, **Gemini 1.5 Flash** y **Gemini Flash Lite**.

## v1.2.0
* **Portada Ejecutiva de Alto Impacto**:
* Diseño geométrico con cortes poligonales fluidos, textura micropuntos (*dot-grid*) y tipografía en dos tonos complementarios.
* Callout técnico de gran formato para la **Capacidad Instalada en kWp**.
* Soporte para logotipo transparente en alta definición, metadatos dinámicos del proyecto y barra de contacto corporativo.
