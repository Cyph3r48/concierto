// The live LLM seam: one forced tool call whose input is the answer.
import { readFileSync } from 'node:fs';
import Anthropic from '@anthropic-ai/sdk';
import type { LLM, LLMRequest } from './types.ts';

type Schema = { type?: string; properties?: Record<string, Schema>; required?: string[]; items?: Schema };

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

export function liveLLM(): LLM {
  let client: Anthropic | undefined;
  return async (req: LLMRequest) => {
    if (!process.env.ANTHROPIC_API_KEY) {
      throw new Error('ANTHROPIC_API_KEY is not set. Export it to run the LLM agents (the Archivist step needs no key).');
    }
    client ??= new Anthropic();
    const content: Anthropic.ContentBlockParam[] = (req.images ?? []).map((img) => ({
      type: 'image',
      source: { type: 'base64', media_type: 'image/jpeg', data: readFileSync(img.path).toString('base64') },
    }));
    content.push({ type: 'text', text: req.prompt });
    const res = await client.messages.create({
      model: req.model,
      max_tokens: 8192,
      system: req.system,
      messages: [{ role: 'user', content }],
      tools: [{ name: 'submit', description: 'Submit your answer.', input_schema: req.schema as Anthropic.Tool.InputSchema }],
      tool_choice: { type: 'tool', name: 'submit' },
    });
    const block = res.content.find((b) => b.type === 'tool_use');
    if (!block || block.type !== 'tool_use') throw new Error(`${req.model} did not call the submit tool`);
    checkShape(req.schema as Schema, block.input);
    return block.input;
  };
}
