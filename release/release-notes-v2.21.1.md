# SolarSim Pro 2.21.1

Mejoras en la vista previa y el PDF de las cotizaciones.

## Cotizaciones

- **Vista previa continua.** La vista «PDF» muestra todas las páginas una debajo de otra, con desplazamiento continuo. La barra indica cuántas páginas tiene (y los anexos) en lugar del paginador.
- **Sello junto a la firma.** Las firmas ocupan dos columnas iguales y el sello se coloca a la derecha de la columna «Cotizado por»: cruza la raya sin tapar el nombre. El sello generado se ajusta al mismo espacio y su texto cabe dentro del aro.
- **Notas más compactas.** Las notas y el recuadro de condiciones usan una letra algo menor y una separación corta entre párrafos. Una cotización pequeña (por ejemplo, cuatro artículos con notas, condiciones, firma y sello) cabe en una sola página.
- **Sello y firma provisionales de Electsun.** Los borradores de Electsun sin sello ni firma propios imprimen un sello y una firma provisionales de fábrica. Lo que subas en «Firmas y sellos» o en el perfil de la empresa siempre tiene prioridad, y un sello quitado a propósito sigue quitado. Al emitir una cotización se guarda la copia que se imprimió; las cotizaciones ya emitidas no cambian.

## Despliegue

- Solo escritorio y web. La API, el visor web, el MCP remoto y la base de datos no cambian; `MIN_CLIENT_VERSION` sigue en 2.21.0.
