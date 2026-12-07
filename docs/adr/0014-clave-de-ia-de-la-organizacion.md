# ADR 0014: Clave de IA de la organización y proxy de Gemini en la API

Estado: aceptado. Amplía el [puerto `LlmClient`](0008-puerto-llm-y-sdk-google-genai.md), que sigue siendo el único camino del cliente hacia el modelo. El [ADR 0015](0015-proveedor-anthropic-claude.md) lo extiende a Anthropic Claude: una clave por proveedor (migración 015), rutas `/api/organization/ai-keys` y proxy `/api/ai/anthropic`; lo de Gemini descrito aquí no cambia en el servidor.

## Contexto

Cada persona tenía que escribir una API Key de Gemini en cada dispositivo. La empresa quiere que la suya se use en toda la app (escritorio, web y móvil) sin escribirla, y que solo los ADMIN puedan verla. Una clave que llega al navegador de una persona es una clave que esa persona puede leer: entregarla «oculta» a los EDITOR no cumple el requisito.

## Decisión

**La clave vive en el servidor, por organización.** Tabla `organization_ai_keys` (migración 014), cifrada con AES-256-GCM, IV aleatorio y el id de la organización como dato autenticado: un valor copiado a otra fila no se descifra. La clave de cifrado sale de `AI_KEY_ENCRYPTION_SECRET` si existe y, si no, de `JWT_SECRET` por HKDF con etiqueta propia, así que desplegar no exige variables nuevas. Un valor que no se puede descifrar se lee como «sin configurar, hay que volver a escribirla». No hay clave global del servidor: una organización nunca gasta la de otra.

**Los miembros llaman a Gemini por la API.** `/api/ai/gemini/v1beta/…` autentica con la sesión normal, comprueba en la base que la cuenta sigue activa y añade la clave. Es un proxy estrecho: solo `generateContent`, `streamGenerateContent` y listar o leer modelos, con nombres de modelo estrictos, destino fijo, sin redirecciones y sin reenviar cabeceras ni parámetros del cliente salvo los necesarios. Límite por persona de 90 peticiones por minuto y 6 a la vez. Los tokens de agente `ssm_…` no llegan: la ruta no está en `AGENT_ROUTES`.

**El 401 significa siempre «sesión».** El rechazo de la clave por Google se traduce a 424 y la falta de clave a 409, con la forma de error de Google y un motivo propio en `details[].reason` (`shared/organizationAi.ts`). Así el cliente distingue «tu sesión expiró» (diálogo de reanudar sesión) de «Google rechazó la clave de la organización» (un EDITOR lee que lo pida a un administrador; un ADMIN va a Ajustes → IA).

**Streaming con latidos.** El túnel de Cloudflare corta a los ~100 s una respuesta sin bytes. Si Google no ha respondido a los 20 s, el proxy abre el flujo y manda comentarios SSE, que el SDK ignora; un fallo posterior viaja dentro del flujo. El cliente del proxy genera siempre en streaming, también las salidas estructuradas. Las llamadas sin streaming se cortan a los 90 s con 504. Cancelar en el cliente cancela la petición a Google.

**Un solo resolvedor en el cliente.** `resolveAiAccess` (`src/features/ai/aiAccess.ts`, puro) responde «cómo llego al modelo»: proxy de la organización, clave de este dispositivo o ninguno, con su motivo. Lo usan todas las llamadas (`openAiClient`) y todos los «¿hay IA?» (`useAiAccess`); `testOrganizationAiAccess` falla si otro archivo lee `geminiApiKey`. Con sesión y clave de la organización manda el proxy; sin sesión, sin clave de la organización o con una API anterior (404), la clave del dispositivo, como antes. Antes de usar la del dispositivo, cada llamada hace su propia consulta a la API: en la primera de la sesión espera la respuesta (8 s por intento); si ya se supo que no había clave o la consulta anterior falló, como mucho 3 s, para que un servidor caído no deje sin IA a quien tiene clave local.

**Nada de la clave en el dispositivo.** El store guarda solo el estado (hay o no, versión y, para ADMIN, los últimos 4 caracteres), en memoria y por servidor, organización y cuenta. La clave revelada vive en el estado del componente de Ajustes.

## Alternativas descartadas

- **Sincronizar la clave cifrada a los clientes.** El cliente tendría que poder descifrarla: cualquier miembro la obtendría.
- **Variable de entorno con una clave global.** Cualquier organización creada con el registro público gastaría la cuota de Electsun.
- **Tokens efímeros de Gemini.** Solo cubren la API en vivo, no `generateContent`.
- **Reimplementar el contrato del modelo en la API.** Duplicaría el adaptador; el proxy conserva el SDK y sus tipos.

## Consecuencias

- La API ve pasar los documentos y conversaciones que antes iban del cliente a Google. No los guarda ni los registra; tampoco inspecciona el contenido del cuerpo: cualquier miembro activo, LECTOR incluido, puede usar la cuota de la organización dentro del límite.
- El límite es por proceso de la API (hoy hay uno solo) y no sustituye a un tope de gasto en la cuenta de Google.
- El cuerpo admite 32 MiB solo en el proxy, porque un documento de 20 MiB ocupa 26,7 MiB en base64.
- Rotar `JWT_SECRET` sin `AI_KEY_ENCRYPTION_SECRET` obliga a volver a escribir la clave en Ajustes → IA.
- Quien ya tuviera acceso a la clave (un ADMIN degradado, o quien la copió antes) la conserva: para retirarla de verdad hay que revocarla en Google y sustituirla.
