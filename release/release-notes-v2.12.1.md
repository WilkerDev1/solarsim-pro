# SolarSim Pro 2.12.1

Parche del asistente: crea propuestas desde una hoja de equipos y una factura en imagen sin tropezar con sus propias herramientas.

## Asistente

- **Equipos fuera del catálogo.** Una batería, inversor o panel que no está en el catálogo (p. ej. de una hoja de precios) se carga con su nombre, su magnitud y el precio de la hoja, sin errores intermedios. El equipo queda como modelo escrito a mano, sin la oferta del modelo que reemplaza.
- **Listas de equipos completas.** Cuando el asistente reescribe una lista entera de equipos, cada fila nueva recibe su identificador y la batería conserva sus valores por defecto (profundidad de descarga y eficiencia).
- **Avisos del resultado final.** Los avisos de «precio genérico» o «queda sin precio» ya no aparecen para un equipo al que el mismo cambio le puso el precio de tu hoja.
- **Anexar la factura en imagen.** La factura o ficha adjuntada como imagen (PNG o JPEG) se anexa a la propuesta como una página PDF también cuando el asistente la usa en un turno posterior. Los archivos del chat tienen identificadores cortos; si el asistente pide uno que no existe, recibe la lista de los disponibles y se corrige solo.
- Cambiar el modelo de un equipo con precio sigue pidiendo confirmación, salvo que el mismo cambio escriba el precio de esa fila (el de tu hoja).

## Despliegue

- **Solo cliente.** Sin migración; la API, el visor web y el MCP remoto no se redespliegan. `MIN_CLIENT_VERSION` sigue en 2.9.0.
- Para agentes externos (MCP remoto) no cambia nada: la descripción actualizada de `attach_file_to_proposal` llegará con su próximo despliegue.
