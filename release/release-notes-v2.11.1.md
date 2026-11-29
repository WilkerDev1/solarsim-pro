# SolarSim Pro 2.11.1

Ajustes del asistente tras usarlo con propuestas reales: menos preguntas, respuestas más cortas y una hoja de costos se pasa entera.

## Precios de tu hoja, sin pedir permiso

- Si el precio de un equipo está en tu hoja o imagen adjunta, o se lo dices, el asistente lo aplica al momento, con deshacer. Sin precio en la hoja usa la oferta de proveedor del catálogo; sin oferta, el precio genérico (señalado como «precio genérico, sin proveedor»); sin ninguno, te pregunta el costo.
- Si prefieres confirmar los precios que escribe a mano, elige «Confirmar solo precios escritos a mano» en Ajustes → Agentes. Viene apagado.
- Cambiar a mano el modelo de un equipo que ya tiene precio sigue pidiendo confirmación, porque ese precio dejaría de corresponder al equipo. Elegir otro modelo del catálogo no pregunta: trae su propio precio.

## Una hoja de costos, entera y en un solo cambio

- Con una hoja de varios equipos (por ejemplo dos modelos de inversor), el asistente pasa todas las filas con su cantidad y su precio.
- Corregido: elegir un equipo y ponerle el precio de la hoja en el mismo cambio fallaba o se quedaba con el precio del catálogo, y una cantidad de paneles indicada se perdía por el dimensionado automático.

## Duplicar y confirmar más fácil

- El asistente puede **duplicar una propuesta** y hacer los cambios en la copia.
- La tarjeta de un cambio es más pequeña: lo que cambió, la cifra principal y el botón; el resto en «Ver detalle».
- Para confirmar un cambio pendiente basta con responder **«sí»** en el chat.

## Respuestas más cortas

- El asistente responde en dos o tres frases y no repite lo que ya muestra la tarjeta.

## Despliegue

- **Solo cliente.** Sin migración; la API, el visor web y el MCP remoto no se redespliegan. `MIN_CLIENT_VERSION` sigue en 2.9.0.
- Para agentes externos (MCP) no cambia nada.
