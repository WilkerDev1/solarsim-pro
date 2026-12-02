# SolarSim Pro 2.12.3

Parche de irradiación: Santiago Rodríguez usa su propia irradiación solar.

## Irradiación por provincia

- **Santiago Rodríguez ya no toma los datos de Santiago.** Al buscar la provincia, la app tomaba la primera coincidencia parcial, y «Santiago» aparece antes en la lista. Ahora busca primero el nombre exacto, con o sin tildes. Santiago Rodríguez pasa de 5.47 a 5.67 horas sol pico diarias de promedio, cerca de un 3.5 % más de producción anual estimada con las mismas pérdidas.
- Las demás provincias, los municipios conocidos (alias) y el valor por defecto se resuelven igual que antes. Los valores de irradiación no cambian.
- Las propuestas de Santiago Rodríguez ya guardadas toman la irradiación correcta al recalcularse. Las que usan irradiación personalizada no cambian.

## Despliegue

- **Solo cliente.** Sin migración; la API, el visor web y el MCP remoto no se redespliegan. `MIN_CLIENT_VERSION` sigue en 2.9.0.
