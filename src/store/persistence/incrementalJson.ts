/**
 * `JSON.stringify` of the persisted workspace that reuses the text of every record that kept its reference.
 *
 * Every write serialized the whole workspace on the UI thread (~12–18 ms at 8 MB, twice a second while typing in a
 * proposal) although an edit changes one record. The persisted value is `{ state, version }`: the wrapper (depth 0),
 * the state (1) and each slice (2) are rebuilt by concatenation; every object or array below them (depth 3: one
 * proposal, quotation, client, snapshot list, organization archive…) is serialized once and its text reused while it
 * keeps its reference. The store never mutates records in place (Zustand state is immutable, and the image codec in
 * `persistedDocumentAssets.ts` already reuses collapsed records by reference), so a kept reference means kept content.
 *
 * The output is byte-identical to `JSON.stringify(value)`: same key order, `undefined`/functions/symbols skipped in
 * objects and `null` in arrays, `toJSON` honoured and boxed primitives unwrapped. The stored format does not change.
 * (The only difference: a record's `toJSON`, at depth 3 or below, receives the key "" instead of its own key.)
 */
const RECORD_DEPTH = 3;

const isBoxed = (value: object) => value instanceof Number || value instanceof String || value instanceof Boolean;
const isRawJSON = (value: object) => (JSON as { isRawJSON?: (value: unknown) => boolean }).isRawJSON?.(value) === true;

export function createIncrementalJson(recordDepth = RECORD_DEPTH) {
  // Weak: a record dropped from the store takes its text with it.
  const texts = new WeakMap<object, string>();
  const write = (input: unknown, depth: number, key: string): string | undefined => {
    if (depth >= recordDepth && input !== null && typeof input === 'object') {
      // A record: its own text, once per reference (JSON.stringify applies its toJSON, if any).
      let text = texts.get(input);
      if (text === undefined) {
        text = JSON.stringify(input);
        if (text !== undefined) texts.set(input, text);
      }
      return text;
    }
    let value = input;
    if (value !== null && typeof value === 'object' && typeof (value as { toJSON?: unknown }).toJSON === 'function')
      value = (value as { toJSON: (key: string) => unknown }).toJSON(key);
    if (value === null || typeof value !== 'object' || isBoxed(value) || isRawJSON(value)) return JSON.stringify(value);
    if (Array.isArray(value)) {
      // A loop, not map(): holes in a sparse array are written as null, like JSON.stringify.
      const items: string[] = [];
      for (let index = 0; index < value.length; index++) items.push(write(value[index], depth + 1, String(index)) ?? 'null');
      return `[${items.join(',')}]`;
    }
    const parts: string[] = [];
    for (const name of Object.keys(value)) {
      const text = write((value as Record<string, unknown>)[name], depth + 1, name);
      if (text !== undefined) parts.push(`${JSON.stringify(name)}:${text}`);
    }
    return `{${parts.join(',')}}`;
  };
  return {
    /** Same text as `JSON.stringify(value)`; `undefined` only where it would return `undefined`. */
    stringify: (value: unknown): string | undefined => write(value, 0, ''),
  };
}
