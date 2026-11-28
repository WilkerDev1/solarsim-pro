/**
 * ¿El mensaje del usuario es un «sí» a un cambio que espera confirmación? Puro. Lo usa la sesión: si hay un cambio pendiente
 * en la última respuesta y el usuario contesta afirmativamente, la app lo confirma (lo mismo que pulsar «Confirmar») antes de
 * mandar el mensaje al modelo. Lo decide el texto del usuario, nunca el modelo ni el contenido de un archivo.
 *
 * Se mira solo la primera cláusula (hasta la primera coma o signo) y debe ser corta y empezar por una afirmación:
 * «sí», «si, hazlo», «ok», «dale», «confirmo», «sí asígnale ese precio». Un «si» condicional («si puedes…», «si no hay…») no cuenta.
 */
const AFFIRMATIVE = /^(s[ií]|sip|ok|okay|okey|vale|dale|hazlo|hazla|confirmo|confirma|conf[ií]rmalo|conf[ií]rmala|apl[ií]calo|apl[ií]cala|acepto|aceptar|adelante|procede|claro|correcto|de acuerdo|perfecto)(?=$|[\s,.;:!?])/i;
const CONDITIONAL_SI = /^si\s+(no|puedes|pudieras|quieres|hay|es|está|esta|se|tu|tú|el|la|los|las|me|te|lo|un|una|algo|acaso|fuera|tienes)\b/i;
const NEGATION = /\b(no|nunca|todav[ií]a no|espera|cancela|rechaz)/i;
const MAX_CLAUSE_WORDS = 6;

export function isChatConfirmation(text: string): boolean {
  const clause = text.trim().replace(/^[¡¿\s]+/, '').split(/[,.;:!?\n]/)[0].trim();
  if (!clause || !AFFIRMATIVE.test(clause)) return false;
  if (CONDITIONAL_SI.test(clause) || NEGATION.test(clause)) return false;
  return clause.split(/\s+/).length <= MAX_CLAUSE_WORDS;
}
