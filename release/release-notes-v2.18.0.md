# SolarSim Pro 2.18.0

Un dock de parámetros más corto, con el precio de cada equipo junto a su selector, resúmenes de resultados al pie de cada vista del simulador y un hub de cotizaciones con el mismo panel lateral que Inicio.

## Simulador: dock de parámetros

- **Precio junto al equipo.** Cada panel, inversor y batería muestra `cantidad × precio c/u` y, debajo, su proveedor o «Genérico ⓘ» con «+ prov.».
- **Secciones renombradas:** «Equipos y precios» (antes «Equipamiento») y «Margen y mano de obra» (antes «Costos y margen»), que queda en fijación de precio, tasa, mano de obra y margen.
- **Sin vistas previas en el dock.** Las cifras de resultados pasan al visor (ver abajo).
- **«Incluir batería»** es ahora un interruptor en el encabezado de Baterías.
- **«Mejor proveedor»** está en una fila «Precios» bajo «Pérdidas del sistema».

## Simulador: resúmenes al pie de cada vista

- **Energía:** «Factura mensual estimada» sin y con sistema, con el ahorro de factura al mes. La liquidación anual del crédito va en una línea aparte. Si la factura sube, dice «Paga RD$X más al mes».
- **Cotización y equipos:** sistema (DC, AC, relación DC/AC, energía útil, autonomía) y precio (costo, ganancia y venta por Wp, venta por kWp, total).
- **Retorno de inversión:** inversión del cliente, venta/Wp, factura y ahorro al mes.
- Cada bloque tiene su ⓘ que explica cómo se desglosa. Los resúmenes no salen en el PDF.

## Cotizaciones

- **Sin botón Sincronizar.** Las cotizaciones se sincronizan solas al abrir el módulo, al editar y con la sincronización general.
- **Panel lateral igual al de Inicio:** cotizaciones, equipo (filtra por autor), carpetas (se puede arrastrar una cotización a una carpeta) y pie con «Gestionar equipo» y tu perfil.
- **Estados en una lista desplegable** junto al buscador, con contadores. En móvil quedan arriba las carpetas.
- **Detalle más legible** en pantallas medianas: cada ítem va en dos filas, sin palabras partidas.

## Despliegue

- **Web:** nueva imagen `solarsim-web:2.18.0-<sha>`.
- **API, visor web y MCP remoto:** sin cambios funcionales (solo el número de versión); no hace falta redesplegarlos y no hay migración.
- `MIN_CLIENT_VERSION` sigue en 2.9.0.
