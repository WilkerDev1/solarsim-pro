# SolarSim Pro 2.14.0

El asistente de IA se equivoca menos y se deja depurar: no inventa equipos, guarda precios genéricos, acepta notas de voz y exporta el chat con todo lo que hizo.

## Asistente de IA

- **Sin falsos errores.** Si una herramienta falla y el asistente la repite con éxito en el mismo turno, ya no aparece la tarjeta de error ni «Sin completar»: el paso se lee «reintentado».
- **No inventa equipos.** Si pides un equipo que no está en el catálogo, el asistente lo dice y propone el más cercano del catálogo en una tarjeta con **Confirmar** y **Rechazar** (responder «sí» también confirma). Siempre pide confirmación, incluso con el modo sin confirmación.
- **Precio genérico.** Cuando le dictas un precio (o viene en tu hoja) para un equipo del catálogo que no tiene ofertas de proveedor, lo guarda también como **precio genérico** de ese equipo: lo añade o lo actualiza, y lo avisa. Deshacer el cambio lo anula. Requiere sesión iniciada.
- **Notas de voz.** El mensaje tiene un micrófono: grabas hasta 3 minutos, Gemini transcribe y el texto queda en el mensaje para que lo revises antes de enviarlo.
  - En **Ajustes → IA e integraciones → Notas de voz del asistente** eliges si se permiten, el modelo de transcripción, el idioma y si la transcripción se envía sola.
  - El audio se envía a Google Gemini.
- **Exportar chat con registro.** El menú de tres puntos del asistente exporta (o copia) la conversación a un archivo `.md` con una sección por cada petición tuya: razonamiento del modelo, cada herramienta con sus argumentos, su resultado y su duración, reintentos y errores, y al final las herramientas y la instrucción de sistema. Sirve para depurar un caso concreto. No incluye la clave ni el contenido de los adjuntos.
- **Tarjetas de cambio más claras.** Icono y franja de color según el estado, los valores nuevos resaltados, y la confirmación pregunta «¿Lo aplico?». Corregido: con nombres de equipo largos la etiqueta se partía letra a letra.

## Actualizaciones

- Las **novedades de la versión** se muestran con títulos, viñetas y negritas en la ventana de actualización, en vez del texto en bruto.

## Despliegue

- Solo cambia la aplicación de escritorio. **API**, **visor web** y **MCP remoto** no se redespliegan y no hay migración.
- `MIN_CLIENT_VERSION` sigue en 2.9.0.
