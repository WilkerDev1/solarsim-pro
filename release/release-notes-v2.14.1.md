# SolarSim Pro 2.14.1

Parche de fluidez: la app de escritorio ya no se traba un instante cada 15 segundos con la sesión iniciada.

## Fluidez

- **Sin pausa periódica.** Con la sesión iniciada, la sincronización automática revisa el servidor cada 15 segundos. Aunque no hubiera ningún cambio, la app volvía a guardar todos tus datos locales en cada revisión, y eso detenía la ventana un momento: unos milisegundos con pocos datos y de 45 a 100 ms con unos 8 MB. Ahora una revisión sin cambios no guarda nada.
- Venía de la 2.9.0 (precios genéricos) y la 2.10.0 (cotizaciones), no solo de las últimas versiones. Se nota más cuantas más propuestas, cotizaciones y precios guardes en el equipo.
- Los cambios reales siguen llegando igual: ediciones y borrados de cotizaciones, plantillas y firmas, precios genéricos y propuestas, y el cambio de cuenta u organización.

## Despliegue

- **Solo cliente.** Sin migración; la API, el visor web y el MCP remoto no se redespliegan. `MIN_CLIENT_VERSION` sigue en 2.9.0.
