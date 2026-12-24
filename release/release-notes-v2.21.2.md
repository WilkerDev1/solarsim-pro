# SolarSim Pro 2.21.2

Sello y firma oficiales de Electsun digitalizados en SVG y configurados como predeterminados en cotizaciones.

## Cotizaciones

- **Sello y firma oficiales de Electsun.** Se digitalizaron en formato vectorial (`src/assets/electsun-stamp.svg` y `src/assets/electsun-signature.svg`) el sello corporativo de Electsun (RNC `1-32-04088-2`, logotipo y teléfono `809-378-6590`) y la firma autorizada, reemplazando las imágenes provisionales de fábrica.
- **Actualización en la biblioteca compartida (migración 020).** Al arrancar la API, la migración aditiva `020_electsun_official_stamp_signature` registra ambos activos en `document_assets` y actualiza los registros predeterminados provisionales de `quotation_signatures` de Electsun para que todos los equipos (escritorio y web) los sincronicen de inmediato. Lo que el usuario suba o configure manualmente sigue teniendo prioridad y las cotizaciones ya emitidas conservan su copia fija.

## Despliegue

- API (migración 020), SolarSim Web y escritorio `2.21.2`. `MIN_CLIENT_VERSION` sigue en `2.21.0`.
