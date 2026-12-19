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

// For a model that answered in text instead of the forced call: the JSON value in it, or an error. Accepts the bare
// value, a fenced block, or the first balanced object in prose. The caller still runs checkShape on the result.
export function extractJson(text: string): unknown {
  const t = text.trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(t)?.[1]?.trim();
  for (const c of [t, fenced]) {
    if (!c) continue;
    try { return JSON.parse(c); } catch { /* try the next reading */ }
  }
  const start = t.indexOf('{');
  for (let end = t.lastIndexOf('}'); start >= 0 && end > start; end = t.lastIndexOf('}', end - 1)) {
    try { return JSON.parse(t.slice(start, end + 1)); } catch { /* shrink to the previous brace */ }
  }
  throw new Error('the model answered in text with no JSON object in it');
}
