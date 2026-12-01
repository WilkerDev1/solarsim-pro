# SolarSim Pro 2.12.0

Precios a la vista al elegir equipos, avisos claros cuando la sesión expira, cotizaciones que salen de una propuesta con ítems reales y un instalador de Windows que ya no duplica accesos directos.

## Precios en el selector de equipos

- El selector del simulador (módulos, inversores, baterías) usa filas de dos líneas: nombre, potencia y tipo (híbrido, inyección, split-phase, trifásico, bifacial…). Se quitan los datos que no ayudan a elegir.
- Cada fila muestra el **precio**. Tocarlo abre los proveedores y demás precios del equipo; sin precio, el botón dice «Agregar precio». Reemplaza al antiguo «+ Prov.».
- Un equipo que solo tiene **precio genérico** lo muestra en ámbar con un ⓘ («precio genérico, sin proveedor»), en el selector y en el Catálogo de equipos, que antes decía «Sin precio disponible».
- Flechas, Enter y Escape funcionan en la lista; los chips de marca ya no se recortan.

## Sesión expirada y acciones bloqueadas

- Cuando la sesión expira por seguridad aparece un único diálogo: **Iniciar sesión** o **Continuar sin conexión**, con lo que queda limitado mientras tanto. Tu trabajo local se conserva.
- Si sigues sin conexión, un indicador en la barra superior lo recuerda y reabre el diálogo.
- Sincronizar, compartir, catálogo, historial de precios, empresa, asistente, clientes y cotizaciones dicen **por qué** no se puede (sesión, versión mínima, sin conexión, solo lectura) en vez de mostrar un error genérico. Los fallos de red se muestran en español.

## De propuesta a cotización

- Al crear una cotización desde una propuesta, paneles, inversores y baterías entran como **ítems reales**: ítem del catálogo enlazado si el equipo sigue en el catálogo, si no ítem libre, con cantidad y precio. El resto del precio llave en mano va en el ítem libre «Instalación y accesorios». Total, base e ITBIS cuadran al centavo.
- Ya no se crea la línea global «Sistema fotovoltaico … llave en mano» con los equipos como filas descriptivas. Las cotizaciones existentes no cambian.
- El menú «⋯» de cada propuesta del listado ofrece **Crear cotización**, y «Abrir COT-…» si ya tiene una enlazada.

## Asistente

- Puedes **pegar archivos y capturas** en el chat. El asistente anexa a la propuesta la factura y las fichas que adjuntes al crearla o actualizarla.

## Windows: instalación y actualizaciones

- «Reiniciar e instalar» actualiza en silencio, sin el asistente de instalación, y reabre la app. Antes el asistente preguntaba en cada actualización «¿Para quién instalar?», y elegir «Para todos los usuarios» creaba una segunda copia con otro acceso directo en el escritorio.
- El instalador se queda siempre en la instalación por usuario (o actualiza la única copia para todos si es la que existe). Si detecta dos copias, actualiza la de usuario y avisa.
- La versión portátil ya no ejecuta el instalador: ofrece la descarga oficial.
- Equipos que ya tienen el icono duplicado: ver «Windows: instalador y accesos directos» en `docs/MAINTENANCE_AND_UPDATES.md`.

## Despliegue

- **Solo cliente.** Sin migración; la API, el visor web y el MCP remoto no se redespliegan. `MIN_CLIENT_VERSION` sigue en 2.9.0.
- Para agentes externos (MCP) no cambia nada.
- La instalación interactiva en Windows (asistente, UAC, aviso de dos copias) no se ha probado en un Windows real; la prueba de instalación de `release.yml` comprueba un único acceso directo y la actualización silenciosa.
