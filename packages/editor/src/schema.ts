// The boundary check for a model's answer: it must match the schema of the one tool the agent forced it to call.
export type Schema = { type?: string; properties?: Record<string, Schema>; required?: string[]; items?: Schema };

// Minimal boundary check: types, required keys, array items. Enough to fail loudly on a malformed answer.
export function checkShape(schema: Schema, v: unknown, path = 'result'): void {
  const bad = (why: string): never => { throw new Error(`LLM returned a malformed ${path}: ${why}`); };
  switch (schema.type) {
    case 'object': {
      if (typeof v !== 'object' || v === null || Array.isArray(v)) return bad('expected an object');
      const o = v as Record<string, unknown>;
      for (const k of schema.required ?? []) if (!(k in o)) bad(`missing required key "${k}"`);
      for (const [k, sub] of Object.entries(schema.properties ?? {})) if (k in o) checkShape(sub, o[k], `${path}.${k}`);
      return;
    }
    case 'array':
      if (!Array.isArray(v)) return bad('expected an array');
      if (schema.items) v.forEach((x, i) => checkShape(schema.items!, x, `${path}[${i}]`));
      return;
    case 'string': if (typeof v !== 'string') bad('expected a string'); return;
    case 'number': case 'integer': if (typeof v !== 'number' || !Number.isFinite(v)) bad('expected a number'); return;
    case 'boolean': if (typeof v !== 'boolean') bad('expected a boolean'); return;
  }
}
