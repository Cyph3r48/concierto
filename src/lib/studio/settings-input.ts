/** What both halves of the saved settings share: the refusal, and what a key may look like. */

/** A refusal with words the operator can act on. The route answers it with `status`. */
export class SettingsError extends Error {
  constructor(message: string, readonly status: 400 | 409 = 400) {
    super(message);
  }
}

export const KEY_RE = /^[\x21-\x7e]{8,400}$/;

/** A key in a request: trimmed text to save, or null (from `null` or "") to clear it. */
export function parseKey(v: unknown, label: string): string | null {
  if (v === null || v === "") return null;
  if (typeof v !== "string" || !KEY_RE.test(v.trim())) throw new SettingsError(`${label} must be 8 to 400 visible characters with no spaces.`);
  return v.trim();
}
