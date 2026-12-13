# SolarSim Pro 2.19.0

SolarSim pasa a ser una aplicación de una sola empresa: Electsun viene configurada de fábrica, cada persona entra con su cuenta y todo lo de la empresa y el equipo queda en dos páginas.

## Inicio de sesión y cuentas

- **Iniciar sesión es obligatorio.** La primera vez hace falta conexión; después se puede trabajar sin ella con la última cuenta usada en el equipo.
- **«Cuentas del equipo».** Un administrador crea cuentas, cambia roles, restablece contraseñas y suspende o reactiva accesos. Cada persona edita sus datos y cambia su contraseña en «Mi cuenta».
- **Contraseña temporal.** Quien recibe una cuenta nueva o un restablecimiento entra con una contraseña temporal y debe crear la suya, con conexión, antes de continuar.
- **Cerrar sesión avisa de lo pendiente.** Si queda algo sin subir, SolarSim dice cuánto y permite sincronizarlo o conservarlo en el equipo. Lo que una persona dejó sin subir solo se sube con su propia cuenta.
- Ya no hay registro público, invitaciones, cambio de organización ni empresas locales.

## Empresa y marca

- **Electsun viene de fábrica.** Propuestas, cotizaciones y enlaces nuevos usan los mismos datos y logos, reunidos en «Empresa y marca». Lo que un administrador quita ahí deja de salir en todos.
- **Al volver a imprimir una propuesta anterior** sale el nombre comercial de Electsun donde antes salía «Mi empresa» o una copia antigua del nombre, y se completan los datos de contacto que nunca se guardaron en ella. Lo que escribiste en la propuesta no cambia.
- **Los enlaces que ya compartiste se ven igual.** Solo cambian si vuelves a publicar la propuesta.

## Propuestas guardadas sin cuenta

- **No se pierden.** Al entrar, SolarSim ofrece una vez importarlas a Electsun. Se copian a tu nombre y el original queda archivado. Si eliges no importarlas, siguen en Ajustes → Respaldo y exportación.
- **Cotizaciones importadas.** Entran como borrador, con su firma, sello y plantilla, y reciben un número nuevo. Las anuladas no se copian.
- **Números de propuesta.** Las importadas conservan su número `SP-…`, que puede coincidir con el de otra propuesta de Electsun. Revísalo antes de enviarlas.
- **La copia exportada en `.json` se puede restaurar** con sus clientes, carpetas, variantes y cotizaciones.

## Sincronización

- Un conflicto de otra persona en una carpeta ya no detiene las propuestas de los demás; SolarSim explica qué queda sin subir y por qué.
- Las variantes esperan a que suba su propuesta original, y la sincronización ya no se da por completada si algo no subió.
- En la web, sin conexión, la página ya no se recarga sola ni pierde lo que estabas escribiendo.

## Despliegue

- **Orden:** API (migración 016 y organización principal marcada) → visor web → MCP remoto → web → escritorio → `MIN_CLIENT_VERSION` 2.19.0. Procedimiento y rollback en `docs/INFRASTRUCTURE_ARCHITECTURE.md`.
- No crear cuentas ni restablecer contraseñas hasta haber subido `MIN_CLIENT_VERSION`: los clientes anteriores no conocen la contraseña temporal.
- Los clientes 2.17.1 y 2.18.0 siguen sincronizando con la API nueva hasta que se suba el mínimo.
