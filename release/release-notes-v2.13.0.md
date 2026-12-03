# SolarSim Pro 2.13.0

Historial de precios por proveedor con gráfica y filtros, y un catálogo más claro para precios, proveedores y alta de equipos.

## Historial de precios

- El historial ahora es **por proveedor**. Cada cambio de una oferta queda registrado con su proveedor y su moneda; cambiar el monto en RD$ también cuenta, aunque el valor en USD no cambie.
- Una **gráfica de evolución** muestra una línea por proveedor con color fijo, «Propuestas y otros», y el precio genérico en ámbar como escalón.
- **Filtros**:
  - periodo: 30 días, 90 días, 6 meses, 1 año, todo o personalizado;
  - tipo de precio: proveedor o genérico;
  - proveedores;
  - moneda: todo en USD, cotizado en USD o cotizado en RD$.
- La tabla, el resumen mensual y la variación a 3, 6 y 12 meses siguen el filtro.

## Precios del equipo

- La ventana «Ofertas de proveedores» pasa a llamarse **«Precios del equipo»** y tiene dos pestañas: Precios e Historial.
- Arriba muestra el **precio automático** que usan las propuestas y de dónde sale: oferta preferida, oferta disponible más económica o precio genérico.
- La oferta que se aplica lleva la marca **«En uso»**, y un botón **«Preferir»** permite elegir el proveedor.
- El **precio genérico** tiene una tarjeta propia, siempre visible, con «Asignar», «Cambiar» y «Quitar».
- Un solo formulario de oferta, en US$ o RD$, igual en todas partes. Si el proveedor ya tiene oferta, lo avisa y ofrece editarla.
- Corregido: editar una oferta en RD$ borraba el monto en pesos y creaba un registro de precio falso.

## Catálogo, proveedores y alta de equipos

- Un único botón **«Agregar equipo ▾»** ofrece dos opciones: «Manual» o «Desde ficha técnica (IA)». «Importar lista de precios» queda aparte.
- Las pestañas muestran contadores.
- La columna «Precio» indica de dónde sale el precio y tiene un botón «Precios».
- **Proveedores**:
  - El precio se edita con un clic: Enter guarda y Esc cancela.
  - «Agregar oferta» busca el equipo.
  - Antes de eliminar un proveedor, la app dice qué se borra.
- **Agregar o editar equipo**:
  - Los datos técnicos siempre están a la vista, y el nombre se sugiere mientras escribes.
  - Precios, precio genérico y ficha técnica van en secciones plegables.

## Agentes

- `get_price_history`, tanto en la app como en el MCP remoto, ahora devuelve los proveedores (`suppliers`) y el historial por proveedor (`bySupplier`). Su definición no cambia.

## Despliegue

- **API**: se redespliega. `GET /api/equipment-prices` acepta filtros opcionales de periodo, tipo, proveedor y moneda. El cambio es aditivo y no requiere migración. Un cliente anterior sigue funcionando, y un cliente nuevo contra la API anterior filtra en local.
- **MCP remoto**: se redespliega para incluir `suppliers` y `bySupplier`.
- **Visor web**: sin cambios.
- `MIN_CLIENT_VERSION` sigue en 2.9.0.
