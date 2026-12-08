/**
 * ¿El mensaje del usuario es un «sí» a un cambio que espera confirmación? Puro. Lo usa la sesión: si hay un cambio pendiente
 * en la última respuesta y el usuario contesta afirmativamente, la app lo confirma (lo mismo que pulsar «Confirmar») antes de
 * mandar el mensaje al modelo. Lo decide el texto del usuario, nunca el modelo ni el contenido de un archivo.
 *
 * La primera cláusula (hasta la primera coma o signo) debe ser corta y empezar por una afirmación: «sí», «si, hazlo», «ok»,
 * «dale», «confirmo», «sí asígnale ese precio». Un «si» condicional («si puedes…», «si no hay…») no cuenta.
 *
 * El resto del mensaje también cuenta, porque confirmar publica o escribe lo compartido y no confirmar solo deja la tarjeta a la
 * espera: un freno («ok, espera, no lo publiques»), una corrección («sí, pero…», «sí, mejor…») o un dato nuevo del propio cambio
 * («sí, por 30 días») NO confirman; el mensaje va al modelo con el cambio aún pendiente. «Sí, y ponle 1650» sí confirma: es otra
 * petición además del sí. Un «ok» o un «perfecto» seguido de una pregunta es una muletilla, no una confirmación; y una
 * afirmación que es ella misma la pregunta («¿sí?», «¿dale?») tampoco confirma, ni la que se pone en duda después («sí, ¿o no?»,
 * «dale, ¿seguro?»): tras un «sí» solo vale preguntar por un dato («sí, ¿cuándo vence?»).
 */
const AFFIRMATIVE = /^(s[ií]|sip|ok|okay|okey|vale|dale|hazlo|hazla|confirmo|confirma|conf[ií]rmalo|conf[ií]rmala|apl[ií]calo|apl[ií]cala|acepto|aceptar|adelante|procede|claro|correcto|de acuerdo|perfecto)(?=$|[\s,.;:!?])/i;
const CONDITIONAL_SI = /^si\s+(no|puedes|pudieras|quieres|hay|es|está|esta|se|tu|tú|el|la|los|las|me|te|lo|un|una|algo|acaso|fuera|tienes)(?=\s|$)/i;
const NEGATION = /\b(no|nunca|todav[ií]a no|espera|cancela|rechaz)/i;
const MAX_CLAUSE_WORDS = 6;

// Sobre el texto sin tildes y en minúsculas (dictado o escrito deprisa: «epera», «todavia»).
/** Frena o corrige, en cualquier sitio del mensaje. */
const BRAKE_OR_CORRECTION = /\b(es?pera(te|me)?|aguanta(te)?|cancela\w*|rechaz\w*|olvida\w*|detente|deten(lo|la)?|todavia no|aun no|ahora no|mejor|pero|aunque|en vez|en lugar|salvo|excepto|cambia\w*|corrige\w*|deja(lo|la|los|las)?|manana)\b/;
/** Excluye, limita, pospone o deja una alternativa abierta: «dale, sin publicarlo», «sí, primero enséñamela», «ok, solo el PDF», «sí, o la otra». */
const LIMIT = /\b(o\b|sin (?!(ningun )?(problemas?|miedo|duda)\b)|solo|solamente|nada mas|menos|antes|primero|hasta|cuando(?![^.;\n]*\?))/;
/** Lo está pensando o lo tiene que consultar: «ok, lo voy a pensar», «sí, déjame consultarlo». */
const UNDECIDED = /\b(pensar(lo|la|melo|mela)|consultar(lo|la)|(voy a|dejame|tengo que|hay que) (pensar|consultar|ver|preguntar)|lo consulto|quizas?|tal vez|creo)\b/;
/** Lo deja para otro momento: «sí, después», «dale, más tarde». «Sí, y después ponle…» es otra petición. */
const LATER = /\b(mas tarde|ahorita|(despues|luego)\s*([.,;:!?\n]|$))/;
/** Una cláusula que empieza negando («ok, no lo publiques»), o un imperativo negativo en medio («ok pues no lo publiques»). */
const NEGATIVE_CLAUSE = /^(y |que |pues |ya |entonces |digo )*(no|nunca|tampoco)\b/;
const NEGATIVE_IMPERATIVE = /\bno (lo |la |los |las |le |les |me |se )*\w+(es|as)\b/;
/** Un plazo es siempre del enlace que se iba a publicar, también como añadido («sí, y que sea por 30 días»). */
const TERM = /\b(dias?|semanas?|mes|meses)\b/;
/** Un número: casi siempre otro valor para lo que se iba a confirmar. */
const NEW_VALUE = /\d/;
const ANOTHER_REQUEST = /^(y|ademas|tambien|luego|despues)\b/;
const FILLER = /^(ok|okay|okey|vale|claro|correcto|de acuerdo|perfecto)\b/;
const QUESTION = /[?¿]|\b(cuanto|cuanta|cuantos|cuantas|cual|cuales|como|cuando|donde|por que)\b/;

/** La propia afirmación va como pregunta: se abre con «¿» o su primera cláusula acaba en «?». */
const ASKED_AFFIRMATION = /^[¡\s]*¿|^[^,.;:!?\n]*\?/;

/** Cada pregunta del mensaje, y la que pide un dato (no duda del «sí»). */
const QUESTIONS = /¿[^?\n]*|[^.;!?\n]*\?/g;
const ASKS_FOR_DATA = /\b(cuant[oa]s?|cuando|donde|por ?que|como (queda|quedo|quedaria)|cual(es)? (es|son|seria))\b/;

const plain = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

export function isChatConfirmation(text: string): boolean {
  if (ASKED_AFFIRMATION.test(text.trim())) return false;
  const message = text.trim().replace(/^[¡¿\s]+/, '');
  const clause = message.split(/[,.;:!?\n]/)[0].trim();
  if (!clause || !AFFIRMATIVE.test(clause)) return false;
  if (CONDITIONAL_SI.test(clause) || NEGATION.test(clause)) return false;
  if (clause.split(/\s+/).length > MAX_CLAUSE_WORDS) return false;
  const whole = plain(message);
  if (BRAKE_OR_CORRECTION.test(whole) || NEGATIVE_IMPERATIVE.test(whole) || LIMIT.test(whole) || TERM.test(whole) || LATER.test(whole) || UNDECIDED.test(whole)) return false;
  if (FILLER.test(whole) && QUESTION.test(whole)) return false;
  if ((whole.match(QUESTIONS) ?? []).some((question) => !ASKS_FOR_DATA.test(question))) return false;
  if (NEW_VALUE.test(plain(clause))) return false;
  const rest = plain(message.slice(clause.length)).replace(/^[\s,.;:!?¡¿]+/, '');
  if (rest.split(/[,.;:!?¡¿\n]+/).some((part) => NEGATIVE_CLAUSE.test(part.trim()))) return false;
  return !NEW_VALUE.test(rest) || ANOTHER_REQUEST.test(rest);
}

/**
 * Publicar un enlace, revocarlo y mandar a la papelera piden un «sí» inequívoco: todo el mensaje tiene que ser la afirmación y, como
 * mucho, la propia acción («sí, publícalo», «sí, revócalo», «dale, bótala»). Cualquier otra palabra (otra petición, otro nombre, la
 * acción contraria) no confirma: el cambio sigue esperando y el mensaje va al modelo. Es una lista de lo que SÍ vale, no de lo que frena.
 */
const PLAIN_YES = 'si sip ok okay okey vale dale hazlo hazla confirmo confirma confirmalo confirmala aplicalo acepto aceptar adelante procede claro correcto de acuerdo perfecto seguro segura estoy que ya pues por favor gracias senor senora';
const ACTION_WORDS: Readonly<Record<string, string>> = {
  publish_proposal_link: 'publica publicar publicalo publicala comparte compartir compartelo compartela genera generar generalo crea crear crealo manda mandalo mandala mandaselo mandasela envia envialo enviala enviaselo enviasela al con cliente y dame damelo pasame pasamelo mandame mandamelo el la ese este esa esta enlace link propuesta',
  revoke_proposal_link: 'revoca revocar revocalo anula anular anulalo quita quitalo elimina eliminalo borra borralo desactiva desactivalo el ese este enlace link',
  move_proposal_to_trash: 'borra borrar borrala elimina eliminar eliminala bota botar botala tira tirala manda mandala envia enviala a la esa esta propuesta papelera',
};
/**
 * Sin un sí expreso ni la acción, solo vale la afirmación pelada («ok», «dale», «perfecto»): «ok gracias», «ok ya» y «gracias por el enlace»
 * cierran la conversación, y «ok, el enlace» lo pide. «Ya confirmó» (sin tilde, igual que «confirmo») habla del cliente.
 */
const BARE_YES = /^\W*((ok|okay|okey|vale|dale|claro|correcto|de acuerdo|perfecto|confirma|aceptar|pues|estoy|segur[oa]|por favor)\W*)+$/;
const EXPRESS_YES = /\b(sip?(?! ya\b)|hazl[oa]|(?<!\b(ya|cliente) )confirmo|confirmal[oa]|aplicalo|acepto|adelante|procede|(publica|comparte|genera|crea|manda|envia|revoca|anula|quita|desactiva|borra|elimina|bota|tira)(r|(se)?l[oa])?)\b/;
/** Depende del cliente («confirma con el cliente») o es un condicional sin tilde ni coma («si confirma», «si procede»). */
const CLIENT_CONFIRMS = /\bconfirm\w* (con |al |el |la )*cliente\b/;
const CONDITIONAL_CONFIRM = /^\W*si (ya )?(confirma|procede|cliente)\b/i;
/** «Crea la propuesta» es otra petición; «crea el enlace», la publicación. */
const ASKS_FOR_PROPOSAL = /\b(crea|genera)\w* (la |esa |esta )?propuesta\b/;
/** Única pregunta que no pone en duda una publicación. */
const ASKS_EXPIRY = /[,.;\s]*¿?\s*(y )?cuando (se )?vence\s*\?/;
/** En lo demás (ediciones, que se pueden deshacer), pedir que se descarte tampoco es un «sí». «Sí, quita el descuento» sigue siéndolo. */
const ASKS_TO_DISCARD = /\b(bota|tirala|revoca|anula|papelera|descarta|desecha|retira|deshaz|ignora|despublica)/;
export const isDestructiveTool = (tool: string): boolean => tool === 'revoke_proposal_link' || tool === 'move_proposal_to_trash';

/** ¿Este mensaje confirma una acción pendiente de esta herramienta? */
export function confirmsTool(text: string, tool: string): boolean {
  if (!isChatConfirmation(text)) return false;
  if (!Object.hasOwn(ACTION_WORDS, tool)) return !ASKS_TO_DISCARD.test(plain(text));
  const said = tool === 'publish_proposal_link' ? plain(text).replace(ASKS_EXPIRY, '') : plain(text);
  if (/[?¿]/.test(said) || ASKS_FOR_PROPOSAL.test(said)) return false;
  if (CONDITIONAL_CONFIRM.test(text) || CLIENT_CONFIRMS.test(said) || !(BARE_YES.test(said) || EXPRESS_YES.test(said))) return false;
  const allowed = new Set(`${PLAIN_YES} ${ACTION_WORDS[tool]}`.split(' '));
  return said.split(/[^a-z0-9ñ]+/).filter(Boolean).every((word) => allowed.has(word));
}

/** Lo que hizo un «sí» con lo pendiente: títulos de lo aplicado, de lo confirmado que sigue en la red (revocar) y de lo que espera su botón. */
export interface ChatConfirmation { applied: string[]; running: string[]; held: string[]; failed: { title: string; error: string }[] }
/** Lo que el usuario resolvió con el botón de una tarjeta desde el último turno: el modelo no lo ve si la app no se lo cuenta. */
export interface ButtonOutcomes { confirmed: string[]; running: string[]; rejected: string[]; failed: { title: string; error: string }[] }
export const ALREADY_RESOLVED = 'Este cambio ya se resolvió.';
export const NO_CONFIRMATION: ChatConfirmation = { applied: [], running: [], held: [], failed: [] };
export const noButtonOutcomes = (): ButtonOutcomes => ({ confirmed: [], running: [], rejected: [], failed: [] });
/** El botón «Confirmar»: aplicado, aún en la red (`running`: revocar un enlace) o fallido. */
export function noteButtonConfirm(out: ButtonOutcomes, title: string, result: { success: boolean; error?: string }, running: boolean): void {
  if (result.error === ALREADY_RESOLVED) return;
  if (!result.success) out.failed.push({ title, error: result.error || 'No se pudo aplicar.' });
  else (running ? out.running : out.confirmed).push(title);
}
/** Lo confirmado con el botón falló después, en la red: deja de contarse como hecho (si aún no se le dijo al modelo) y se anota el fallo. */
export function noteButtonFailure(out: ButtonOutcomes, title: string, error: string): void {
  for (const list of [out.confirmed, out.running]) if (list.includes(title)) list.splice(list.indexOf(title), 1);
  out.failed.push({ title, error });
}
/** Lo que un turno que no llegó a salir se llevó, de vuelta delante de lo anotado después. */
export const mergeButtonOutcomes = (first: ButtonOutcomes, later: ButtonOutcomes): ButtonOutcomes => ({
  confirmed: [...first.confirmed, ...later.confirmed], running: [...first.running, ...later.running],
  rejected: [...first.rejected, ...later.rejected], failed: [...first.failed, ...later.failed],
});
const APPLIED_NOTE = 'El usuario acaba de confirmar esos cambios pendientes con este mensaje y la app ya los aplicó: no los repitas.';
const FAILED_NOTE = 'El usuario quiso confirmar esto y NO se aplicó, por el motivo de error. Díselo; si caducó, vuelve a prepararlo.';
const RUNNING_NOTE = 'El usuario acaba de confirmar esto y la app lo está haciendo: aún no hay resultado y puede fallar. No lo prepares otra vez; compruébalo con get_proposal_deliverables (include: ["link"]) antes de darlo por hecho.';
const BUTTON_CONFIRMED_NOTE = 'confirmedByButton: el usuario los confirmó con el botón de su tarjeta y la app ya los aplicó; ya no están pendientes, no los repitas.';
const BUTTON_REJECTED_NOTE = 'rejectedByButton: el usuario los rechazó con el botón de su tarjeta; no se aplicaron y ya no están pendientes.';
const HELD_NOTE = 'La app NO aplicó estos cambios pendientes con este mensaje: no está claro a cuál se refiere (hay varios, se abrió otra propuesta o pidió otra cosa). Siguen esperando: no los prepares otra vez ni los des por hechos; nómbralos y pide que pulse el botón de la tarjeta que corresponda.';

/** Lo que el modelo lee en `appContext` sobre las confirmaciones de este turno: las del «sí» escrito y las del botón. Puro. */
export function confirmationContext(confirmation: ChatConfirmation, button: ButtonOutcomes): Record<string, unknown> {
  const failed = [...confirmation.failed, ...button.failed];
  const buttonNote = [button.confirmed.length ? BUTTON_CONFIRMED_NOTE : '', button.rejected.length ? BUTTON_REJECTED_NOTE : ''].filter(Boolean).join(' ');
  return {
    ...(confirmation.applied.length ? { confirmedByUser: confirmation.applied, note: APPLIED_NOTE } : {}),
    ...(confirmation.running.length || button.running.length ? { confirmedInProgress: [...confirmation.running, ...button.running], confirmedInProgressNote: RUNNING_NOTE } : {}),
    ...(confirmation.held.length ? { notConfirmed: confirmation.held, notConfirmedNote: HELD_NOTE } : {}),
    ...(failed.length ? { confirmationFailed: failed, confirmationFailedNote: FAILED_NOTE } : {}),
    ...(button.confirmed.length ? { confirmedByButton: button.confirmed } : {}),
    ...(button.rejected.length ? { rejectedByButton: button.rejected } : {}),
    ...(buttonNote ? { buttonNote } : {}),
  };
}
