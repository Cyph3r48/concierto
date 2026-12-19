// The OpenAI-compatible chat-completions adapter, for OpenAI and for Ollama's /v1. This is the only editor file that
// calls fetch. A key goes only to the origin of the base URL it was configured with: redirects are never followed,
// so an answer of 3xx cannot carry the Authorization header to another host.
import { readFileSync } from 'node:fs';
import { extractJson } from './schema.ts';
import type { LLMRequest } from './types.ts';

export interface ChatTarget { baseUrl: string; apiKey?: string; model: string; timeoutMs: number; tokenParam: 'max_completion_tokens' | 'max_tokens' }

interface Message { content?: string | null; tool_calls?: { function?: { name?: string; arguments?: string } }[] }

const errText = (body: string) => body.slice(0, 500).replace(/\s+/g, ' ');

export async function chatComplete(t: ChatTarget, req: LLMRequest): Promise<unknown> {
  const images = (req.images ?? []).map((img) => ({
    type: 'image_url', image_url: { url: `data:image/jpeg;base64,${readFileSync(img.path).toString('base64')}` },
  }));
  const body = {
    model: t.model,
    [t.tokenParam]: 8192,
    messages: [
      { role: 'system', content: req.system },
      { role: 'user', content: images.length ? [...images, { type: 'text', text: req.prompt }] : req.prompt },
    ],
    tools: [{ type: 'function', function: { name: 'submit', description: 'Submit your answer.', parameters: req.schema } }],
    tool_choice: { type: 'function', function: { name: 'submit' } },
  };
  const url = `${t.baseUrl}/chat/completions`;
  const res = await fetch(url, {
    method: 'POST',
    redirect: 'manual',
    signal: AbortSignal.timeout(t.timeoutMs),
    headers: { 'content-type': 'application/json', ...(t.apiKey ? { authorization: `Bearer ${t.apiKey}` } : {}) },
    body: JSON.stringify(body),
  }).catch((e: unknown) => { throw new Error(`${t.model}: request to ${new URL(url).origin} failed: ${e instanceof Error ? e.message : e}`); });
  if (res.status >= 300 && res.status < 400) {
    throw new Error(`${t.model}: ${new URL(url).origin} answered with a redirect (HTTP ${res.status}). Redirects are refused so a key cannot leave its own origin.`);
  }
  const text = await res.text();
  if (!res.ok) throw new Error(`${t.model}: HTTP ${res.status} from ${new URL(url).origin}: ${errText(text)}`);
  let msg: Message | undefined;
  try { msg = (JSON.parse(text) as { choices?: { message?: Message }[] }).choices?.[0]?.message; } catch { /* handled below */ }
  if (!msg) throw new Error(`${t.model}: ${new URL(url).origin} sent no chat message: ${errText(text)}`);
  const call = msg.tool_calls?.find((c) => c.function?.name === 'submit');
  if (call) {
    try { return JSON.parse(call.function?.arguments ?? ''); } catch { throw new Error(`${t.model}: the submit call's arguments are not JSON`); }
  }
  // Some models ignore a forced call and answer in text. The caller accepts that only if it passes checkShape.
  if (msg.content) return extractJson(msg.content);
  throw new Error(`${t.model} did not call the submit tool`);
}

// Is an Ollama server up at this /v1 base URL, and which models does it list? The /api/tags path sits beside /v1.
export async function listOllamaModels(baseUrl: string, timeoutMs: number): Promise<string[]> {
  const res = await fetch(`${baseUrl.replace(/\/v1$/, '')}/api/tags`, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const j = (await res.json()) as { models?: { name?: string }[] };
  return (j.models ?? []).flatMap((m) => (m.name ? [m.name] : []));
}
