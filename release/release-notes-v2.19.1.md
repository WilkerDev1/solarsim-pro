# SolarSim Pro 2.19.1

Correcciones de la 2.19.0: la ventana de actualización, el inicio de sesión, la importación de propuestas guardadas sin cuenta y varios textos que no se leían.

## Actualizaciones

- **El aviso de versión mínima ya no tapa la ventana de actualización.** Los botones de abajo se pueden pulsar, el fondo no se desplaza y, al cerrarla, el foco vuelve al botón que la abrió.
- **La ventana muestra las novedades reales de la versión** en lugar de un texto antiguo fijo.

## Inicio de sesión y cuentas

- **Contraseña temporal.** Una respuesta tardía del servidor ya no puede levantar el cambio de contraseña pendiente.
- **En un equipo ya configurado**, la pantalla de entrada ya no habla del primer inicio de sesión. Sin conexión dice que hace falta internet para entrar.

## Propuestas guardadas sin cuenta

- **La oferta de importarlas aparece al volver la conexión**, sin cerrar y abrir SolarSim.

## Lectura e iconos

- «Resultados pendientes» y el aviso de versión mínima se leen bien en el tema oscuro.
- El ⓘ del Resumen vuelve a mostrar su explicación.
- La aplicación y el instalador usan el icono de Electsun, con los bordes limpios.

## MCP local

- Con la sesión caducada o un cambio de contraseña pendiente, responde con un error claro en lugar de una lista vacía.

## Despliegue

- Solo escritorio y web. La API, el visor web, el MCP remoto y la base de datos no cambian; `MIN_CLIENT_VERSION` sigue en 2.19.0.
