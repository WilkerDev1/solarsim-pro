# SolarSim Pro 2.15.0

SolarSim Pro llega a la web con experiencia móvil centrada en el asistente, sincronización de anexos manuales entre equipos, nuevo diseño del asistente y revocación real de enlaces compartidos.

## SolarSim Web y experiencia móvil

- **Plataforma web completa.** Misma interfaz y motor que escritorio a partir de 1024 px, y shell móvil dedicado por debajo de 1024 px con el asistente como pantalla principal, barra superior, cajón de navegación y vistas mobile-first para Ajustes (en dos niveles), Propuestas, Simulador, PDF, Cotizaciones, Clientes, Empresa y Papelera.
- **Cambio de ancho sin pérdidas.** Cruzar 1024 px conserva la conversación del asistente, el borrador y la propuesta activa sin remontar el panel.

## Asistente de IA

- **Nuevo lenguaje visual y navegación autorizada.** El asistente puede navegar entre vistas y abrir propuestas; en móvil alterna entre el chat y la vista solicitada sin perder el hilo.
- **Entregables reales y escáner con evidencia.** `get_proposal_deliverables` genera el PDF fusionado real (avisando si falta algún anexo) y consulta el enlace publicado; `publish_proposal_link` siempre pide confirmación. El escáner de listas de precios/fichas muestra evidencia por fila, conserva una vez los equipos `CONSULTAR` sin precio y pide confirmación antes de escribir en el catálogo.
- **Consentimiento explícito para anexos y precios aislados.** Adjuntar archivos del chat al entregable PDF exige confirmación explícita con vista de archivo y destino; los costos unitarios editados en una propuesta nunca sobrescriben el catálogo compartido ni precios genéricos.
- **Deshacer fiable tras sincronización.** La verificación de conflictos usa huellas JSON canónicas para que el reordenamiento JSONB del servidor no bloquee Deshacer, mientras sigue protegiendo cambios reales posteriores.

## Anexos manuales y visor web

- **Anexos manuales entre equipos.** Los PDFs adjuntos manualmente se sincronizan por referencia inmutable (`project_attachment_files`, migración 013) y se descargan bajo demanda al exportar desde otro equipo; cerrar sesión o cambiar de cuenta purga la caché local de anexos.
- **Revocación real de enlaces compartidos.** Ahora se distingue **Revocar enlace** (desactiva el enlace en el servidor con confirmación, validación de organización y rol de escritura, cabeceras `no-store` y limpieza de caché local) de **Ocultar del historial** (solo local). Los enlaces revocados, vencidos o inexistentes muestran una pantalla neutra sin marca ni contacto de otra organización.

## Despliegue

- **Visor web (`propuesta.electsun.net`):** desplegar antes del cliente para activar `DELETE /api/share/:id` y la pantalla neutra de enlace no disponible.
- **Web (`solarsimweb.electsun.net`):** nueva imagen `solarsim-web:2.15.0-<sha>`.
- **API (`solarsim.electsun.net`) y MCP remoto:** migración 013 ya aplicada en producción sin cambios funcionales de servidor; `MIN_CLIENT_VERSION` se mantiene en `2.9.0`.
