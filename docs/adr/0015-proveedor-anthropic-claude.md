# ADR 0015: Anthropic Claude como segundo proveedor de IA

Estado: aceptado; pendiente la [verificación en vivo](#verificación-en-vivo-antes-del-release). Amplía el [puerto `LlmClient`](0008-puerto-llm-y-sdk-google-genai.md) y la [clave de IA de la organización](0014-clave-de-ia-de-la-organizacion.md); no sustituye a ninguno.

## Contexto

La app solo hablaba con Gemini. Se quiere poder trabajar con los modelos Claude, con la clave del dispositivo o con la de la organización, sin duplicar el bucle del asistente ni los escáneres y sin cambiar nada a quien sigue con Gemini. El puerto ya separa a quien llama del SDK, y el proxy de la API ya resuelve sesión, límites y cifrado: faltaban un segundo adaptador y una clave por proveedor. Anthropic publica el SDK oficial `@anthropic-ai/sdk`, cuyos valores de fábrica (dos reintentos, registro en consola) chocan con las reglas del puerto.

## Decisión

**Un segundo adaptador, no un segundo puerto.** `src/services/llm/anthropicAdapter.ts` implementa `LlmClient` y es el único archivo que importa `@anthropic-ai/sdk`, con versión exacta `1.17.0`. Lo común con Gemini (intento con `AbortController` y plazo propios, lectura del JSON, montaje de la respuesta) vive en `adapterSupport.ts`, sin SDK. `createAiClient` (`src/features/ai/aiClient.ts`) carga bajo demanda solo el adaptador que toca. El adaptador fija:

- `maxRetries: 0`: los reintentos y el modelo de reserva son de quien llama. El plazo del SDK queda 10 s por detrás del nuestro.
- `dangerouslyAllowBrowser: true`: corre en el renderer con la clave que su dueño escribió en ese equipo, como el de Gemini.
- `logLevel: 'off'` y `openTelemetry: false`: ni la conversación ni sus errores salen por la consola.
- Nunca `temperature`, `top_p` ni `top_k`.

`testLlmBoundary` vigila los importadores de cada SDK, que un adaptador no importe al otro, que `electron/` no alcance ninguno y las versiones exactas. `testAnthropicAdapterContract` inspecciona lo que el SDK envía: sin muestreo, una sola petición ante un error y cancelación con su motivo.

**Un proveedor activo, sin saltos entre proveedores.** `aiProvider` (Gemini de fábrica) decide con quién trabajan el asistente y los escáneres; cada proveedor guarda su clave de dispositivo y su modelo. `resolveAiAccess`, `useAiAccess` y `openAiClient` aceptan un proveedor y, sin él, usan el activo. Si al activo le falta la clave, se dice: nunca se usa el otro por su cuenta. El modelo de reserva es siempre del mismo proveedor (`fallbackModelForProvider`): Sonnet 5.5 de fábrica y Haiku 5.5 de respaldo. Un turno del asistente termina con el proveedor y el modelo con que empezó.

**Las diferencias entre modelos, en `profileOf`.**

| Modelo | Razonamiento | `toolMode: 'any'` |
|---|---|---|
| Sonnet 5.5, Opus 5.5, Fable 5.1 y 5.2 | `adaptive` con `effort` | Rechazan la herramienta obligada: `tool_choice: auto` y una instrucción en `system` |
| Haiku 5.5 y de 4.6 a 5.0 | `adaptive` con `effort` | `tool_choice` `tool` (una herramienta) o `any` (varias) |
| Anteriores a 4.6 | `budget_tokens`, que se omite con una herramienta obligada | `tool_choice` `tool` o `any` |

**Salida estructurada por dos caminos.** `nativeOutputFormat` decide por la forma del esquema, no por su nombre:

- `output_config.format` si la API puede compilarlo: facturas.
- La herramienta `entregar_resultado`, con el esquema entero, si no puede: mapas de claves libres (tarifas), más de 9 campos opcionales (fichas técnicas y listas de precios; la API documenta 24, pero en vivo tarda unos 30 s con 12 y rechaza 14), más de 16 uniones o palabras clave no admitidas. Donde no se puede obligar la herramienta, un objeto JSON devuelto como texto también vale.

**El razonamiento firmado vuelve solo dentro del turno en curso.** Ahí hace falta para seguir tras una herramienta. En los turnos cerrados su firma está atada a `system`, `tools` y el historial anterior, que la app cambia entre turnos: se omite. Al cambiar de proveedor la conversación sigue, pero ninguno recibe el razonamiento del otro.

**Una tabla nueva para las claves.** La migración aditiva 015 crea `organization_provider_ai_keys`, con una fila por organización y proveedor. El cifrado es el del ADR 0014 con `${organizationId}:${provider}` como dato autenticado: un valor copiado entre organizaciones o proveedores no se descifra. Gemini sigue en `organization_ai_keys`, con su dato autenticado de siempre, y `/api/organization/ai-key` no cambia: una API devuelta a la 2.16.0 lee y escribe su clave igual. Las rutas nuevas son `/api/organization/ai-keys` (estado de todos) y `/api/organization/ai-keys/:provider` (con `/reveal`), con los mismos permisos y CAS, y atienden también a Gemini sobre su tabla.

**Un núcleo de proxy y un dialecto por proveedor.** `server/src/modules/aiProxy.ts` tiene lo común: sesión, límites por persona, clave, plazos, cancelación y latidos SSE. `geminiProxy.ts` y `anthropicProxy.ts` aportan rutas, autenticación y forma de error. El de Anthropic (`/api/ai/anthropic`) es igual de estrecho:

- Solo `POST /v1/messages`, `GET /v1/models` y `GET /v1/models/:model`, con destino fijo, sin redirecciones y con 32 MiB de cuerpo. Los tokens `ssm_…` no llegan.
- Hacia Anthropic va `Authorization: Bearer` con la clave de la organización. De las cabeceras del cliente solo cuentan `anthropic-version` (si falta o está mal formada, `2026-10-21`) y `anthropic-beta` (validada; si no es válida, se omite).
- El streaming lo decide el campo `stream` del cuerpo, que se reenvía byte a byte.
- El 401 sigue siendo solo «sesión». Un 401, un 402 o un problema de facturación o de la clave se traduce a 424 `ORGANIZATION_KEY_REJECTED`; la falta de clave, a 409 `ORGANIZATION_KEY_MISSING`.
- La clave, y cualquier texto con forma de clave `sk-ant-…`, se borra de errores, respuestas y flujo, también partida entre dos trozos.

**Las notas de voz siguen en Gemini.** Claude no acepta audio. La sesión del asistente pide el acceso a Gemini de forma explícita (`openClient('gemini')`, la misma resolución que `openAiClient('gemini')`) aunque el proveedor activo sea Claude. Sin clave de Gemini lo explica (`VOICE_NEEDS_GEMINI_MESSAGE`) y el audio no sale del equipo.

**Red.** La CSP de la web añade `https://api.anthropic.com` a `connect-src`, para la clave del dispositivo. El contenedor de la API necesita salida HTTPS a `api.anthropic.com`, para la de la organización.

## Alternativas descartadas

- **Añadir `provider` a `organization_ai_keys`.** Cambiaría la clave primaria de una tabla que la 2.16.0 lee y escribe: volver atrás dejaría de ser seguro.
- **Un solo camino de salida estructurada.** Con `output_config.format` para todo, la API rechaza fichas, tarifas y listas de precios; con la herramienta para todo, las facturas pierden la garantía de formato.
- **Pasar al otro proveedor cuando uno falla.** Enviaría documentos a una empresa que la persona no eligió y gastaría otra cuenta sin avisar.

## Consecuencias

- **La API va antes que los clientes.** El cliente nuevo consulta solo `/api/organization/ai-keys`. Con una API 2.16.0 recibe 404 y usa la clave del dispositivo, también para Gemini: quien dependía de la clave de la organización se queda sin IA hasta actualizar la API.
- Con Claude activo, los textos, los documentos y los resultados de las herramientas van a Anthropic; las notas de voz, a Google. El panel lo dice en «Contexto y privacidad».
- Los límites del proxy se cuentan por persona y por proveedor, en cada proceso de la API; no sustituyen a un tope de gasto en la cuenta de Anthropic.
- Cada subida del SDK pasa por la prueba de contrato. Un modelo nuevo obliga a revisar `profileOf`: un nombre que no reconoce se trata como los más recientes.

## Verificación en vivo antes del release

Las pruebas usan transporte sintético: fijan lo que se envía, no que Anthropic lo acepte. Antes de publicar, con una clave real y fuera de CI:

1. Turno del asistente con varias herramientas en Sonnet 5.5, Opus 5.5, Haiku 5.5 y Fable 5.2: declaraciones aceptadas y razonamiento reenviado dentro del turno.
2. Los cuatro escáneres (factura, lista de precios, ficha y tarifas), al menos en Sonnet 5.5 y Haiku 5.5, para cubrir los dos caminos y los dos modos de herramienta.
3. Lo mismo por el proxy con una cuenta EDITOR, un documento cercano a 20 MiB y una respuesta que tarde más de 20 s.
4. Clave revocada: 424 y aviso, sin diálogo de sesión.
5. Web publicada con clave del dispositivo: ningún bloqueo de CSP.
6. Nota de voz con Claude activo, con y sin clave de Gemini.

`checkToolDeclarations.ts`, `checkScannerSchemas.ts` y `evalAssistant.ts` (en `scripts/qa/`) prueban modelos de Claude con `ANTHROPIC_API_KEY` y `--model claude-…`.
