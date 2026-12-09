# SolarSim Pro 2.17.1

El asistente aprovecha mejor lo que le envías y entiende montos en pesos, y las propuestas salen con el nombre comercial de tu empresa.

## Asistente de IA

- **Hasta 8 archivos por mensaje** (antes 3).
- **Recuerda los archivos de la conversación.** Puedes pedirle que anexe o consulte un documento que enviaste antes, sin adjuntarlo otra vez.
- **Lee las notas de fichas e imágenes**, incluidas anotaciones a mano y tablas, también varios mensajes después.
- **Montos en pesos.** Si dices «la tarifa es 23 pesos el kWh», la app lo convierte con la tasa de la propuesta y muestra la cuenta. Vale también para equipos, mano de obra, extras y descuentos fijos.
- **Menos falsas alarmas.** Conoce el precio del kWh, el ITBIS de cada extra y los anexos de la propuesta, encuentra equipos por marca y potencia, y sabe qué confirmaste con el botón. Un error que corrige solo ya no deja una tarjeta roja.
- **Duplicar abre la copia**, lista para editar.
- **Anexar sin confirmar, si quieres.** El ajuste está en **Ajustes → Agentes e IA** y viene apagado. Al encenderlo, el asistente anexa en cuanto se lo pides y puedes deshacerlo. Se configura en cada equipo.

## Propuestas y PDF

- **Nombre comercial.** El PDF y los enlaces nuevos muestran el nombre comercial de la organización; si está vacío, la razón social. Las propuestas existentes también lo toman, salvo las que tengan un nombre escrito a mano.
- **Corregido:** el PDF seguía diciendo «Electsun Dominicana SRL» aunque cambiaras el membrete.
- **Corregido:** los archivos exportados cambiaban espacios, acentos y ñ por guiones bajos.

## Guardado en la web

- **Corregido:** después de muchas ediciones con el asistente aparecía «No se pudo guardar en este equipo». El historial de cambios ocupa mucho menos y lo ya guardado se compacta al abrir la app. En los cambios más antiguos puede dejar de estar disponible **Deshacer**.

## Despliegue

- **Web:** nueva imagen `solarsim-web:2.17.1-<sha>`.
- **API, visor web y MCP remoto:** sin cambios funcionales; no hace falta redesplegarlos y no hay migración.
- `MIN_CLIENT_VERSION` sigue en 2.9.0.
