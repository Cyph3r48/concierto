// Which LLM runs the agents: parsed once, at the boundary, from the environment and the CLI. Pure: it is handed
// the environment (by llm.ts) and reads nothing itself, so a test can feed it any environment.
import type { LLMRole } from './types.ts';

export const PROVIDERS = ['anthropic', 'openai', 'ollama', 'pi'] as const;
export type Provider = (typeof PROVIDERS)[number];

export const LLM_ROLES: readonly LLMRole[] = ['storyEditor', 'cutter', 'captioner', 'critic'];

// Per provider and role. `undefined` for Pi means "no --model flag": Pi uses the model its own login and settings pick.
export const DEFAULT_MODELS: Record<Provider, Record<LLMRole, string | undefined>> = {
  anthropic: { storyEditor: 'claude-opus-5-5', cutter: 'claude-sonnet-5-5', captioner: 'claude-haiku-5-5', critic: 'claude-opus-5-5' },
  openai: { storyEditor: 'gpt-5', cutter: 'gpt-5-mini', captioner: 'gpt-5-nano', critic: 'gpt-5' },
  // Ollama Cloud models served through the local Ollama server. The Critic reads frames, so it needs a vision model.
  ollama: { storyEditor: 'gpt-oss:120b-cloud', cutter: 'gpt-oss:120b-cloud', captioner: 'gpt-oss:20b-cloud', critic: 'kimi-k3.1-pro:cloud' },
  pi: { storyEditor: undefined, cutter: undefined, captioner: undefined, critic: undefined },
};

export const OPENAI_BASE_URL = 'https://api.openai.com/v1';
export const DEFAULT_OLLAMA_HOST = 'http://127.0.0.1:11434';
export const DEFAULT_TIMEOUT_MS = 300_000;

// The environment variables the LLM layer reads. A process that starts the editor for a job passes exactly these on.
// The render, probe and ASR children never get them (proc.ts).
export const LLM_ENV_KEYS = ['MAESTRO_LLM', 'MAESTRO_MODEL', 'MAESTRO_LLM_TIMEOUT_MS', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'OLLAMA_HOST'] as const;

interface Base { model?: string; timeoutMs: number }
export type LLMConfig =
  | (Base & { provider: 'anthropic'; apiKey?: string })
  | (Base & { provider: 'openai'; apiKey?: string; baseUrl: string })
  | (Base & { provider: 'ollama'; baseUrl: string })   // baseUrl ends in /v1
  | (Base & { provider: 'pi' });

export function modelFor(config: LLMConfig, role: LLMRole): string | undefined {
  return config.model ?? DEFAULT_MODELS[config.provider][role];
}

function parseProvider(v: string): Provider {
  const p = v.trim().toLowerCase();
  if ((PROVIDERS as readonly string[]).includes(p)) return p as Provider;
  throw new Error(`unknown LLM provider "${v}": use one of ${PROVIDERS.join(', ')} (set MAESTRO_LLM or --llm)`);
}

// "127.0.0.1:11434" and "http://host:11434/" both work, as they do for the ollama CLI.
function ollamaBase(host: string): string {
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(host) ? host : `http://${host}`;
  let url: URL;
  try { url = new URL(withScheme); } catch { throw new Error(`OLLAMA_HOST "${host}" is not a host or URL`); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error(`OLLAMA_HOST "${host}" must be http or https`);
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}/v1`;
}

export function parseLLMConfig(env: Record<string, string | undefined>, flags: { provider?: string } = {}): LLMConfig {
  const provider = parseProvider(flags.provider ?? (env.MAESTRO_LLM || 'anthropic'));
  const model = env.MAESTRO_MODEL?.trim() || undefined;
  let timeoutMs = DEFAULT_TIMEOUT_MS;
  if (env.MAESTRO_LLM_TIMEOUT_MS) {
    timeoutMs = Number(env.MAESTRO_LLM_TIMEOUT_MS);
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1000) throw new Error(`MAESTRO_LLM_TIMEOUT_MS must be a whole number of milliseconds, at least 1000, got "${env.MAESTRO_LLM_TIMEOUT_MS}"`);
  }
  const base = { model, timeoutMs };
  switch (provider) {
    case 'anthropic': return { ...base, provider, apiKey: env.ANTHROPIC_API_KEY || undefined };
    case 'openai': return { ...base, provider, apiKey: env.OPENAI_API_KEY || undefined, baseUrl: OPENAI_BASE_URL };
    case 'ollama': return { ...base, provider, baseUrl: ollamaBase(env.OLLAMA_HOST?.trim() || DEFAULT_OLLAMA_HOST) };
    case 'pi': return { ...base, provider };
  }
}
