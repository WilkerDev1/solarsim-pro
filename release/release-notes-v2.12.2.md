# SolarSim Pro 2.12.2

Parche del documento: la cotización y el cuadro resumen de inversión se ven más limpios y minimalistas, con el mismo diseño.

## Cotización

- **Totales sin «USD» repetido.** Una nota pequeña indica que los precios están en dólares estadounidenses; las líneas ya no repiten «(USD)» ni «US$».
- **Sin «Sub-total sin ITBIS».** El recuadro empieza en el total general.
- **«Total si califica Ley 57-07»** con un nombre más corto y fondo verde claro.
- Se quitó la nota del 40 % bajo «Incentivos de Ley 57-07»; la tabla ya lo muestra.

## Cuadro resumen

- **Sin subtítulos bajo las cifras.** Las tarjetas muestran solo el rótulo y la cifra.
- **Tipo de instalación.** Sustituye a «Régimen de inyección» y cambia según el sistema: Interconectado, Híbrido (red con baterías), Inyección Cero o Aislado.
- **Aplica a la Ley:** solo «SÍ» o «NO».
- **Fila 05:** en grande, el total con el descuento de ITBIS; en pequeño, la inversión neta tras el beneficio de la Ley 57-07.
- **Retorno de inversión:** sin el recuadro gris; bajo la barra, los años de recuperación (ámbar) y de ganancia (verde).

## Empresa

- El sitio web por defecto pasa a **electsun.net** y el nombre de fábrica a «Electsun S.R.L.». Las propuestas que tenían guardado el sitio o el pie de fábrica anteriores toman el nuevo valor. El nombre y el sitio del **perfil de empresa** se cambian en Ajustes → Empresa.

## Despliegue

- **Solo cliente.** Sin migración; la API, el visor web y el MCP remoto no se redespliegan. `MIN_CLIENT_VERSION` sigue en 2.9.0.
- El visor web conserva los rótulos anteriores hasta su próximo despliegue.
