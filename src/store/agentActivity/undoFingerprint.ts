/**
 * Huella de un valor para saber si cambió: JSON canónico, con las claves de cada objeto ordenadas por punto de código (no
 * `localeCompare`) y los arreglos en su orden. Al sincronizar, PostgreSQL JSONB reordena las claves y el ACK o el pull
 * sustituyen al objeto local con los mismos valores: la huella no debe cambiar por eso. `undefined` cuenta como ausente
 * (igual que en JSON) y `null` no.
 */
export const fingerprint = (value: unknown): string =>
  JSON.stringify(value ?? null, (_key, current) =>
    current && typeof current === 'object' && !Array.isArray(current)
      ? Object.fromEntries(Object.keys(current as Record<string, unknown>).sort().map((k) => [k, (current as Record<string, unknown>)[k]]))
      : current,
  );

const DIGEST = /^h1:/;

/** cyrb53: 53 bits, síncrono (SubtleCrypto no lo es). Detecta cambios; no es una firma ni protege de nadie. */
function cyrb53(text: string, seed: number): string {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0');
}
const digest = (canonical: string): string => `h1:${canonical.length.toString(16)}:${cyrb53(canonical, 0)}${cyrb53(canonical, 0x9e3779b9)}`;

/**
 * Lo que guarda la actividad en vez del JSON entero (que repetía los logos de la propuesta en cada cambio): un resumen de
 * longitud fija. Vacía, ya resumida o ilegible queda igual; una heredada sin ordenar se canoniza antes.
 */
export function digestFingerprint(stored: string): string {
  if (!stored || DIGEST.test(stored)) return stored;
  try {
    return digest(fingerprint(JSON.parse(stored)));
  } catch {
    return stored;
  }
}

/** ¿`current` sigue siendo lo que guardó la huella `stored` (resumen o JSON heredado)? Una huella ilegible nunca coincide. */
export const matchesFingerprint = (stored: string, current: unknown): boolean => {
  const expected = digestFingerprint(stored);
  return DIGEST.test(expected) && expected === digest(fingerprint(current));
};
