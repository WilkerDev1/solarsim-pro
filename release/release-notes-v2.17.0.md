# SolarSim Pro 2.17.0

El asistente y los escáneres pueden funcionar con Claude, además de Gemini.

## Claude, además de Gemini

- **Eliges el proveedor en Ajustes → IA.** Google Gemini sigue siendo el predeterminado. Al cambiar a Anthropic Claude puedes elegir el modelo; el inicial es Sonnet 5.5.
- **Una clave por proveedor.** Un administrador guarda la clave de Claude de la empresa igual que la de Gemini, o cada persona usa la de su dispositivo. La app avisa si pegas la clave de un proveedor en el otro.
- **Mismo asistente y mismos escáneres.** Claude lee facturas, listas de precios, fichas técnicas y tarifas, y pide las mismas confirmaciones.
- **Las notas de voz siguen en Gemini**, porque Claude no acepta audio. Con Claude activo hace falta también una clave de Gemini para usarlas.
- **Privacidad.** Con Claude activo, los mensajes y documentos van a Anthropic, y las notas de voz, a Google. Si un proveedor falla, la app no pasa al otro por su cuenta.

## Asistente de IA

- **Respeta los paneles puestos a mano.** Al cambiar el consumo u otro dato ya no ajusta la cantidad, salvo que se lo pidas o aceptes su propuesta.
- **Crédito de la Ley 57-07 más claro.** Distingue el total de lo que se recupera cada año durante tres años.

## Despliegue

- **API:** desplegar antes que la web y el escritorio. Aplica la migración 015 (aditiva). Necesita salida HTTPS a `api.anthropic.com`.
- **Web:** nueva imagen `solarsim-web:2.17.0-<sha>`.
- **Visor web y MCP remoto:** sin cambios funcionales; no hace falta redesplegarlos.
- `MIN_CLIENT_VERSION` sigue en 2.9.0.
