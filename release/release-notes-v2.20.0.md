# SolarSim Pro 2.20.0

Logos de clientes y proveedores en las cotizaciones, precios ocultos por ítem, «Total general», nombres de PDF por tipo de sistema, un historial de cambios completo de cada propuesta y las fotos y fichas de los equipos en el resumen.

## Clientes y proveedores

- **El directorio pasa a «Clientes y proveedores».** Cada ficha se marca como cliente, proveedor o ambos y puede llevar su logo (PNG, JPEG o WebP).
- **Una cotización puede ir dirigida a un cliente o a un proveedor.** Al elegirlo del directorio se copian sus datos y su logo, y la hoja imprime «Cliente» o «Proveedor» con el logo sobre el nombre. El logo se puede reemplazar o quitar solo en esa cotización; cambiar la ficha después no reescribe documentos ya hechos.

## Cotizaciones

- **Ocultar el precio de cada ítem por separado** (botón del ojo en «⋯»). El documento imprime «Incluido» en lugar del precio y el importe, pero la línea sigue sumando en subtotal, ITBIS y total.
- **«Total general»** destacado al final del desglose de la hoja, con el mismo rótulo en el editor y en el panel de detalle.

## Propuestas

- **Nombre del PDF según el sistema:** «Propuesta de Inyección ELECTSUN - Cliente.pdf», «Propuesta Híbrida ELECTSUN - Cliente.pdf» (con baterías) o «Propuesta Aislada ELECTSUN - Cliente.pdf» (sin red).
- **Historial de cambios en la nube.** La pestaña «Historial» del resumen muestra quién cambió qué y cuándo, campo por campo (antes → después), agrupado por secciones, y permite «Restaurar a este punto»; la restauración queda registrada como un cambio más y conserva el seguimiento comercial, el cliente enlazado y la carpeta. Lo ve todo el equipo desde cualquier PC o la web. Reemplaza las antiguas «versiones locales», que se descartan al actualizar.
- **Abrir una propuesta ya no cuenta como actualización** si no cambiaste nada.
- **Fotos y fichas de los equipos en el resumen:** cada equipo muestra su foto del catálogo (o la portada de su ficha) y un enlace «Ficha» cuando la tiene.

## Despliegue

- **API primero**, con las migraciones 017 (rol y logo de clientes) y 018 (historial de cambios); después web, visor web y MCP remoto en 2.20.0.
- `MIN_CLIENT_VERSION` sube a 2.20.0 tras publicar el escritorio: una versión anterior que editara un borrador borraría los precios ocultos y el logo del destinatario.
