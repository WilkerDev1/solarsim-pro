# Empresa y marca

La vista «Empresa» (`companies-hub`, `CompanyCenterView`) es una barra superior con dos páginas: **Empresa y marca**, los datos de Electsun que se copian a las propuestas nuevas, y **Cuentas del equipo** (ADMIN) o **Mi cuenta** (EDITOR y LECTOR). La app es de una sola empresa: la interfaz no crea, cambia ni une organizaciones, no invita cuentas y no gestiona membretes locales.

## Empresa y marca

El perfil se sincroniza desde `/api/organization/profile` y es el emisor de las propuestas nuevas. ADMIN edita identidad, contacto, logo, sello, marca de agua, lema y condiciones de pago; EDITOR y LECTOR lo consultan. La vista previa enseña el encabezado y la portada con los datos tal como están en el formulario. Sirve en los dos temas, desde 1024×700 en Electron y en el shell móvil (una columna, 44 px táctiles, acciones fijas abajo con cambios pendientes).

Reglas (`src/features/company/companyBrandForm.ts`, puro; lo vigilan `testCompanyBrandPage` y `e2e/09-company-brand.spec.ts`):

- **Se guarda lo modificado.** El formulario guarda solo las ediciones pendientes sobre el último perfil confirmado; `sharedProfilePatch` envía la razón social y esos campos con `baseVersion`. Vaciar un campo lo quita (`''`).
- **Restablecer** un campo, o «Restaurar valores de Electsun», rellena el formulario con la marca de fábrica; no se guarda hasta pulsar «Guardar cambios». El servidor fusiona el perfil y no puede volver a dejar un campo ausente, así que restablecer uno que ya tenía valor envía el de fábrica. El RNC, el sello y las condiciones de pago no tienen valor de fábrica y no se tocan.
- **Conflicto (409).** Se descarga la versión nueva, las ediciones propias se conservan encima y el aviso nombra los campos que ambos cambiaron; el siguiente guardado usa la versión revisada. Lo mismo ocurre si la versión nueva llega por sincronización con ediciones pendientes.
- **Sin poder guardar** (sin conexión, sesión expirada, versión antigua, perfil sin sincronizar) ADMIN ve el formulario en solo lectura, con el motivo junto al estado y lo escrito intacto. Si el servidor no responde, el estado dice «Sin sincronizar».
- **Logo para fondo oscuro**: solo se consulta. El servidor no lo guarda; lo aporta la marca de fábrica y acompaña únicamente a su logo.
- Los colores y las notas de garantía del perfil se conservan en el servidor, pero no se muestran ni se envían.

El membrete compartido usa `org-company:<organizationId>` y la versión confirmada del servidor. Se descarga al iniciar sesión, al sincronizar proyectos y al abrir la página. El store bloquea las mutaciones locales de ese perfil, y el guardado comprueba en BD que la cuenta sigue siendo ADMIN. Una respuesta de una sesión anterior o de otra organización se descarta. Cambiar el perfil no reescribe propuestas previas ni plantillas particulares de PDF.

Los membretes locales de versiones anteriores siguen guardados, ya sin interfaz para editarlos. Si uno configurado es el emisor activo del equipo, la página lo dice y ofrece usar los datos de Electsun. El perfil local del consultor tampoco tiene editor: con sesión, los documentos usan la cuenta.

## Nombre impreso

La propuesta (PDF, hoja editable y enlace compartido) muestra el **nombre comercial** (`commercialName`) y, si está vacío, la **razón social** (`name`): `issuerDisplayName` en `shared/documentTexts/issuerName.ts`, única regla. La razón social se conserva donde es un dato fiscal: la línea del RNC en la página de cotización de la propuesta, donde acompaña al nombre comercial (`quotation.issuerLegalName`: solo si el RNC de la propuesta es el vigente del membrete, si es distinta y el nombre no se escribió a mano) y el emisor del módulo Cotizaciones (`issuerFromCompany`), que tiene un solo nombre, impreso con el RNC.

Precisiones sobre el nombre impreso:

- La razón social vigente del membrete y el nombre que sembró el producto («Electsun Dominicana S.R.L.» y sus variantes, `RETIRED_COMPANY_NAMES`), guardados en una propuesta o plantilla, son copias automáticas y no una personalización (`isInheritedIssuerName`). Una propuesta que los copió al crearse muestra el nombre vigente del membrete (PDF y enlaces que se publiquen desde entonces) sin reescribirse; los enlaces ya publicados no cambian. Si su membrete no está en el equipo o es el local de fábrica sin configurar, se usa el de la organización (`documentCompany`) y, sin ella, la marca de fábrica ([Marca de fábrica](#marca-de-fábrica)). Cualquier otro nombre guardado sigue congelado (también una razón social o un nombre comercial anteriores que el membrete ya no tiene); «Restablecer» sobre ese texto en la hoja lo vuelve a enlazar al membrete.
- Una plantilla de documento guarda solo la identidad que difiere del membrete al guardarla (`withoutCompanyIdentity`): las propuestas nuevas toman el nombre, contacto y logo vigentes.

## Cuentas

La segunda página es provisional (`TeamAccountsTab`): para ADMIN reutiliza la gestión de cuentas de Ajustes › Organización (`OrganizationSection`: crear, editar rol o acceso, restablecer contraseña y retirar, contra `/api/users`); para los demás muestra los datos de la sesión. Los permisos efectivos se consultan en BD y no se elimina el último administrador activo.

Retirar acceso preserva identidad e historial. Una cuenta exclusiva retirada queda desactivada y puede reactivarse desde el equipo. Restablecer la contraseña de una identidad exclusiva invalida los tokens anteriores.

La API de esta versión conserva las rutas de organizaciones e invitaciones, y el cliente sus métodos en `CompanyService` y `switchOrganization`, sin interfaz que los use.

## Marca de fábrica

La app emite como Electsun con sesión y sin ella: la marca viene de fábrica en la instalación (`src/features/brand/electsunBrand.ts`, única regla; `src/services/electsunCompanyProfile.ts` la reexporta). Lleva razón social Electsun S.R.L., nombre comercial ELECTSUN SRL, +1 (809) 378-6590, info@electsun.com.do, electsun.net, dirección en Plaza Toledo, lema, Instagram, colores, marca de agua y dos logos: a color para fondos claros (portada, visor web, cotizaciones) y blanco para fondos oscuros (la banda de color de la cabecera del PDF). No incluye el RNC ficticio de los defaults históricos.

- **Resolución** (`brandedOrganizationCompany`): manda el último perfil confirmado por el servidor; un campo que el servidor no envía usa el de fábrica y uno enviado vacío (`''`) es un dato que ADMIN quitó. El membrete guardado conserva lo que envió el servidor y la lista de campos enviados (`organizationProfileFields`); un perfil aplicado por una versión anterior, sin la lista, se vuelve a aplicar en la siguiente sincronización y mientras tanto cuenta como ausente solo lo que nunca llegó. El logo blanco solo acompaña al logo de fábrica: con un logo propio de la organización, la cabecera usa ese mismo logo.
- **Documentos nuevos** (`resolveIssuerCompany`, que es `getActiveCompany` y `newDocumentCompany`): «Nueva simulación», el asistente, los borradores de IA y las cotizaciones toman el membrete de la organización resuelto con la marca; si el activo es el local de fábrica sin configurar («Mi empresa»), el de la organización si ya se sincronizó y, sin sesión o antes de sincronizar, la marca de fábrica. Así en línea y sin conexión salen los mismos datos. Un membrete local configurado se usa tal cual. Convertir una propuesta en cotización usa su membrete con la misma regla (`issuerCompanyForProposal`).
- **«Sin configurar» exige evidencia** (`isUnconfiguredFactoryCompany`), nunca solo el id `comp-default-rd` ni un nombre histórico: el membrete local de fábrica con un nombre sembrado («Mi empresa» o `RETIRED_COMPANY_NAMES`), sin nombre comercial propio y sin ningún dato propio (RNC, contacto, lema, logos, sello; los valores de ejemplo antiguos no cuentan). Con cualquier personalización es un membrete configurado y se usa tal cual. Ante la duda, lo guardado queda congelado.
- **Propuestas guardadas**: no cambian (lo fija la copia dorada de `testBrandSavedProposalsGolden`). Única excepción: las del membrete de fábrica sin configurar **que guardaron su copia sin marca** (contacto y logos vacíos) o ninguna copia. Su «Mi empresa» sigue al emisor vigente (la organización o, sin ella, la marca), como los nombres de `RETIRED_COMPANY_NAMES`; lo que nunca copiaron también; lo que sí guardaron (contacto vacío, sin logo) se imprime igual. Si el membrete ya no existe, o la propuesta guardó otros datos, «Mi empresa» es un nombre escrito y sigue congelado.
- **Plantillas del membrete de fábrica sin configurar**: al guardarlas no se fijan su nombre de marcador ni los vacíos de su copia sin marca, así que «Guardar como plantilla» desde una propuesta antigua no deja a las nuevas sin contacto ni logo. Un membrete de fábrica configurado conserva lo que diga su plantilla, también «Mi empresa».
- **Empresa y marca**: el perfil compartido se muestra resuelto con la marca y al guardarlo se envía la razón social y solo los campos modificados (`sharedProfilePatch`). Lo que no se tocó sigue ausente en el servidor; vaciar un campo lo quita.
- **Limitación conocida**: los valores predeterminados de los textos `company.*` de una propuesta se calculan con el membrete de la organización tal como está guardado, sin la marca, para no cambiar lo que imprimen las propuestas guardadas sin copia del emisor. Por eso «Restablecer» un dato de contacto en la hoja lo deja vacío si el servidor nunca envió ese campo, aunque la propuesta nueva lo haya copiado de la marca.

Aplicar la identidad al perfil del servidor debe seleccionar explícitamente el ID de la organización verificada, con respaldo y CAS; no se crea otra organización ni se detecta pertenencia por el nombre.

## Aislamiento y compatibilidad

El cliente archiva el espacio durable por servidor y organización: propuestas, carpetas, historiales, colas, conflictos, catálogo, tarifas, membretes y preferencias. Cambio de contexto descarta respuestas asíncronas de la sesión anterior y reinicia diálogos sensibles. La época de sesión invalida solicitudes; la identidad y el ámbito del formulario determinan su ciclo de vida. Una renovación normal de token o un rechazo temporal en el mismo ámbito no deben borrar los borradores de Ajustes, del membrete ni del perfil compartido. Los secretos transitorios se limpian cuando corresponde. Cerrar sesión recupera el espacio local; iniciar sesión no adjudica documentos locales a una empresa.

La migración del caché antiguo distribuye pertenencias explícitas e inferibles, incluyendo historial y comandos pendientes. Datos sin pertenencia identificable permanecen en el ámbito inicial; no se inventa su titularidad. El historial de propuestas web se separa por servidor y organización. Registros legacy sin pertenencia demostrable se conservan en cuarentena y no se adjudican a la organización activa; respuestas tardías de una carga no se incorporan a otro ámbito. Referencias técnicas oficiales pueden compartirse sin precios privados; modelos personalizados de Electsun permanecen privados. La copia del propietario conserva precios y cambios pendientes.

La API conserva `users.organization_id` como pertenencia primaria por compatibilidad, agregando pertenencias secundarias y perfil compartido. La migración aditiva 003 crea membresías/invitaciones y añade `auth_version`, `company_profile` y `profile_version`. Perfil compartido y política de funciones tienen versiones independientes. Servidores antiguos reciben un mensaje de actualización requerida, sin simular las nuevas capacidades.

## Despliegue

El perfil (lema, Instagram, marca de agua) se guarda en el JSONB existente de la organización, sin migración adicional; requiere una API que incluya esos campos. Los ensayos de escritura usan bases desechables; el despliegue sigue [infraestructura](INFRASTRUCTURE_ARCHITECTURE.md).

No volver a API 2.2.0 después de usar membresías secundarias o revocaciones nuevas: desconoce esos permisos y podría conceder acceso indebido. El rollback debe usar una API compatible con la migración y los controles actuales. No revertir ni eliminar tablas para restaurar binarios. Conservar respaldo y probar recuperación antes del despliegue.

## Verificación

Las integraciones usan PostgreSQL Docker efímero; ningún test escribe en producción. La suite incluye aislamiento de organizaciones, CAS, invitaciones, revocación, escrituras en espera y conservación de atribución tras retirar acceso. El cliente cubre conservación de colas/historiales/metadatos entre ámbitos, snapshots documentales y respuestas tardías. Las capturas de QA se guardan solo localmente en `docs/qa/` (ver [QA](QA.md)).
