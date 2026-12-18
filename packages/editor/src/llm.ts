// The live LLM seam: one forced tool call whose input is the answer.
import { readFileSync } from 'node:fs';
import type Anthropic from '@anthropic-ai/sdk';
import { checkShape } from './schema.ts';
import type { Schema } from './schema.ts';
import type { LLM, LLMRequest } from './types.ts';

export function liveLLM(): LLM {
  let client: Anthropic | undefined;
  return async (req: LLMRequest) => {
    if (!process.env.ANTHROPIC_API_KEY) {
      throw new Error('ANTHROPIC_API_KEY is not set. Export it to run the LLM agents (the Archivist step needs no key).');
    }
    // Loaded here, not at the top, so a run that never calls a live model never loads the provider SDK.
    client ??= new (await import('@anthropic-ai/sdk')).default();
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
