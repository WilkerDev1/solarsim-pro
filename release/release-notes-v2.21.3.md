# SolarSim Pro 2.21.3

Corrección de diseño en el módulo de cotizaciones para evitar que la cápsula flotante del Asistente cubra el botón **Eliminar** del detalle.

## Cotizaciones

- **Pie del detalle siempre visible sobre el Asistente.** El catálogo de cotizaciones reserva el espacio inferior de la cápsula flotante del Asistente (`--qh-fab-clearance`) en el área principal y en la altura máxima del dock de detalle (en vista lateral y apilada), dejando **Emitir**, **Anular** y **Eliminar** accesibles por encima del botón flotante sin necesidad de desplazar. Cuando el Asistente está desactivado en Ajustes (`data-assistant="off"`), ese espacio se libera.
- **Margen inferior en editor y biblioteca.** El formulario, la vista previa del editor y la biblioteca de plantillas/firmas amplían su margen inferior en escritorio para no solapar los últimos controles con el Asistente.

## Despliegue

- Solo cliente: SolarSim Web y escritorio `2.21.3`. Sin cambios en API, base de datos, visor ni MCP remoto. `MIN_CLIENT_VERSION` sigue en `2.21.0`.
