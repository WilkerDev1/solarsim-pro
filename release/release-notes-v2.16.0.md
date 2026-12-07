# SolarSim Pro 2.16.0

La IA funciona con la clave de la empresa sin escribirla en cada equipo, la web aprovecha mejor la pantalla del móvil y el asistente confirma con más cuidado y hace más cosas.

## Clave de IA de la empresa

- **Una sola clave para todos.** Un administrador la guarda en **Ajustes → IA** y todo el equipo usa el asistente y los escáneres en escritorio, web y móvil sin escribir ninguna clave.
- **Solo los administradores pueden verla.** Se guarda cifrada en el servidor y no llega a los equipos de los demás.
- **Sin clave de empresa, todo sigue igual.** Cada persona usa la clave guardada en su dispositivo. También sirve de respaldo si el servidor no responde.

## SolarSim Web en el móvil

- **Pantalla mejor aprovechada.** Elementos más pequeños, compositor del chat de una sola fila e inicio que cabe sin desplazarse, con las acciones rápidas a la vista.

## Asistente de IA

- **Confirma solo con un «sí» claro.** «Ok, espera», «sí, pero…», «sí, después» o «sí, ¿o no?» ya no aplican el cambio pendiente. «Ok, gracias» tampoco publica, revoca ni borra. Publicar, revocar y mandar a la papelera exigen que el mensaje sea solo la confirmación; si añades otra petición, esperan su botón.
- **Revoca enlaces y manda propuestas a la papelera**, siempre con confirmación. La tarjeta muestra «En curso» hasta que el visor responde, y el error si falla. Si no puede consultar los enlaces de la empresa, lo dice en vez de asegurar que no hay ninguno.
- **Responde «¿y si…?» sin cambiar nada.** «¿Y si le pongo 20 paneles?» calcula el resultado sin tocar la propuesta.
- **Cambios relativos.** «Súbele 200 kWh» o «quítale 2 paneles» se calculan desde el valor actual.
- **Respuestas más cortas** y precios en pesos con la tasa de la propuesta.

## Propuestas

- **Cobertura objetivo y cobertura real.** Se muestran por separado, porque la cantidad de paneles casi nunca da el porcentaje exacto. Con paneles puestos a mano, el asistente los conserva y pregunta antes de cambiarlos.
- **Distribuidora según la provincia.** Las propuestas nuevas eligen la que corresponde. En las guardadas no cambia nada: si no coincide, se avisa. En La Altagracia se usa EDEESTE, salvo que en Ajustes esté CEPM.
- **«Nueva simulación»** abre con la provincia, la distribuidora y la tarifa de Ajustes.

## Despliegue

- **API:** desplegar antes que los clientes. Aplica la migración 014 (aditiva). Necesita salida HTTPS a `generativelanguage.googleapis.com`.
- **Web:** nueva imagen `solarsim-web:2.16.0-<sha>`.
- **Visor web y MCP remoto:** sin cambios funcionales; no hace falta redesplegarlos.
- `MIN_CLIENT_VERSION` sigue en 2.9.0.
