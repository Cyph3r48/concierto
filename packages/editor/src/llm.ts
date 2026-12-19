// The live LLM seam: one forced call whose input is the answer, on the provider chosen in llm-config.ts.
// This file and proc.ts are the only editor code that reads the environment. Every provider's answer passes through
// the same checkShape here, so a model that ignores the forced call and writes JSON text is accepted only if it fits.
import { readFileSync } from 'node:fs';
import type Anthropic from '@anthropic-ai/sdk';
import { modelFor, parseLLMConfig } from './llm-config.ts';
import type { LLMConfig } from './llm-config.ts';
import { chatComplete } from './llm-openai.ts';
import { piComplete } from './llm-pi.ts';
import { checkShape } from './schema.ts';
import type { Schema } from './schema.ts';
import type { LLM, LLMRequest } from './types.ts';

export * from './llm-config.ts';

// Read the environment once, at the boundary. Throws a clear message for an unknown provider or a bad value.
export function loadLLMConfig(flags: { provider?: string } = {}): LLMConfig {
  return parseLLMConfig(process.env, flags);
}

export function liveLLM(config: LLMConfig = loadLLMConfig()): LLM {
  const complete = adapter(config);
  return async (req: LLMRequest) => {
    const answer = await complete(req);
    checkShape(req.schema as Schema, answer);
    return answer;
  };
}

function adapter(config: LLMConfig): (req: LLMRequest) => Promise<unknown> {
  switch (config.provider) {
    case 'anthropic': return anthropic(config);
    case 'openai': {
      return (req) => {
        if (!config.apiKey) throw new Error('OPENAI_API_KEY is not set. Export it to run the agents on OpenAI (the Archivist step needs no key).');
        return chatComplete({ baseUrl: config.baseUrl, apiKey: config.apiKey, model: modelFor(config, req.role)!, timeoutMs: config.timeoutMs, tokenParam: 'max_completion_tokens' }, req);
      };
    }
    case 'ollama':
      return (req) => chatComplete({ baseUrl: config.baseUrl, model: modelFor(config, req.role)!, timeoutMs: config.timeoutMs, tokenParam: 'max_tokens' }, req);
    case 'pi':
      return (req) => piComplete({ model: modelFor(config, req.role), timeoutMs: config.timeoutMs }, req, process.env);
  }
}

function anthropic(config: Extract<LLMConfig, { provider: 'anthropic' }>) {
  let client: Anthropic | undefined;
  return async (req: LLMRequest) => {
    if (!config.apiKey) {
      throw new Error('ANTHROPIC_API_KEY is not set. Export it to run the LLM agents (the Archivist step needs no key).');
    }
    // Loaded here, not at the top, so a run that never calls a live model never loads the provider SDK.
    client ??= new (await import('@anthropic-ai/sdk')).default({ apiKey: config.apiKey, timeout: config.timeoutMs });
    const model = modelFor(config, req.role)!;
    const content: Anthropic.ContentBlockParam[] = (req.images ?? []).map((img) => ({
      type: 'image',
      source: { type: 'base64', media_type: 'image/jpeg', data: readFileSync(img.path).toString('base64') },
    }));
    content.push({ type: 'text', text: req.prompt });
    const res = await client.messages.create({
      model,
      max_tokens: 8192,
      system: req.system,
      messages: [{ role: 'user', content }],
      tools: [{ name: 'submit', description: 'Submit your answer.', input_schema: req.schema as Anthropic.Tool.InputSchema }],
      tool_choice: { type: 'tool', name: 'submit' },
    });
    const block = res.content.find((b) => b.type === 'tool_use');
    if (!block || block.type !== 'tool_use') throw new Error(`${model} did not call the submit tool`);
    return block.input;
  };
}
