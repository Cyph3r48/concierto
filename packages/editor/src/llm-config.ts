// Which LLM runs the agents: parsed once, at the boundary, from the environment and the CLI. Pure: it is handed
// the environment (by llm.ts) and reads nothing itself, so a test can feed it any environment.
import type { LLMRole } from './types.ts';

export const PROVIDERS = ['anthropic', 'openai', 'chatgpt', 'ollama', 'ollama-local', 'pi'] as const;
export type Provider = (typeof PROVIDERS)[number];

export const LLM_ROLES: readonly LLMRole[] = ['storyEditor', 'cutter', 'captioner', 'critic'];

// What the user picks, in one table: the Settings page is rendered from it and parseLLMConfig, checkLLM and the pickers
// read it, so a provider is added here and nowhere else. `undefined` default (Pi): no --model flag, Pi uses the model
// its own login and settings pick.
export type Billing = 'per-call' | 'plan' | 'free';

/** How Ollama Cloud is reached: straight to ollama.com with an API key, or through the Ollama app on this computer (signed in, no key). */
export const OLLAMA_CONNECTIONS = ['direct', 'local-app'] as const;
export type OllamaConnection = (typeof OLLAMA_CONNECTIONS)[number];
export const OLLAMA_CLOUD_ORIGIN = 'https://ollama.com';
/** The OpenAI-compatible base the adapter calls. The key goes to this origin and nowhere else. */
export const OLLAMA_CLOUD_BASE = `${OLLAMA_CLOUD_ORIGIN}/v1`;

export interface OllamaRoute {
  label: string;
  /** Direct only: the fixed address, shown read-only. The local app's address is the user's OLLAMA_HOST. */
  address: string | null;
  /** The variable holding the key this route sends. Only the direct route has one. */
  keyEnv?: 'OLLAMA_API_KEY';
  defaults: Record<LLMRole, string>;
}

export interface ProviderInfo {
  label: string;
  blurb: string;
  /** How a live edit is charged: `per-call` is billed per use (the user approves a ceiling), `plan` counts against a subscription's limits, `free` runs on this computer. */
  billing: Billing;
  /** The environment variable that holds this provider's key. Ollama Cloud's key belongs to its direct route (`routes`). Local Ollama and Pi take none. */
  keyEnv?: 'ANTHROPIC_API_KEY' | 'OPENAI_API_KEY';
  /** Ollama Cloud only: the two ways to reach it, each with its own model names. `defaults` below is the default route's. */
  routes?: Record<OllamaConnection, OllamaRoute>;
  /** Runs through the Ollama server at OLLAMA_HOST. `cloud` models are the `-cloud` / `:cloud` ones; `local` runs on this machine with no internet. */
  ollama?: 'cloud' | 'local';
  /** Runs through the Pi coding agent, limited to this one Pi provider: its models are the picker's list and its login is the readiness check. */
  piProvider?: string;
  defaults: Record<LLMRole, string | undefined>;
  /** The picker's list when the provider has no live one. Every model here accepts images. */
  known: readonly string[];
  /** Local only: what to download when no model is installed (see `recommend` below). */
  recommend?: readonly { model: string; size: string; note: string }[];
}

export const CODEX_PROVIDER = 'openai-codex';

// Through the local app Ollama names a hosted model `name:tag-cloud` or `name:cloud`; ollama.com itself names it `name:tag` or `name`.
const OLLAMA_DIRECT_DEFAULTS: Record<LLMRole, string> = { storyEditor: 'gpt-oss:120b', cutter: 'gpt-oss:120b', captioner: 'gpt-oss:20b', critic: 'kimi-k3.1-pro' };
const OLLAMA_APP_DEFAULTS: Record<LLMRole, string> = { storyEditor: 'gpt-oss:120b-cloud', cutter: 'gpt-oss:120b-cloud', captioner: 'gpt-oss:20b-cloud', critic: 'kimi-k3.1-pro:cloud' };

export const PROVIDER_TABLE: Record<Provider, ProviderInfo> = {
  anthropic: {
    label: 'Claude', blurb: 'Anthropic. Needs an Anthropic API key.', billing: 'per-call', keyEnv: 'ANTHROPIC_API_KEY',
    defaults: { storyEditor: 'claude-opus-5-5', cutter: 'claude-sonnet-5-5', captioner: 'claude-haiku-5-5', critic: 'claude-opus-5-5' },
    known: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'],
  },
  openai: {
    label: 'OpenAI', blurb: 'API key (billed per use). For your ChatGPT plan, choose ChatGPT subscription.', billing: 'per-call', keyEnv: 'OPENAI_API_KEY',
    defaults: { storyEditor: 'gpt-5', cutter: 'gpt-5-mini', captioner: 'gpt-5-nano', critic: 'gpt-5' },
    known: ['gpt-5', 'gpt-5-mini', 'gpt-5-nano'],
  },
  // The ChatGPT plan through Pi's `openai-codex` login: no key, no per-call bill, counted against the plan's limits. Ids are
  // stored bare (`gpt-6.2-sol`); `piModelId` adds the `openai-codex/` prefix Pi wants, and `canonicalModel` drops it if typed.
  // Tiers from Pi's price list: Luna is the small fast one, Terra the middle, Sol the strong one, Astra the costliest (it
  // would burn the plan's allowance). 6.1 and 6.2 Sol and 6.1 Terra have a 500K window; the others 272K. All accept images.
  chatgpt: {
    label: 'ChatGPT subscription', blurb: 'Uses your ChatGPT login through the Pi coding agent. No API key and no per-call cost (it counts against your plan\'s usage limits).',
    billing: 'plan', piProvider: CODEX_PROVIDER,
    defaults: { storyEditor: 'gpt-6.2-sol', cutter: 'gpt-6.1-terra', captioner: 'gpt-6-luna', critic: 'gpt-6.2-sol' },
    known: [],
  },
  // Ollama Cloud: big hosted models. Default route is straight to ollama.com with an API key; the other goes through the
  // Ollama app on this computer (signed in with `ollama signin`). The Critic reads frames, so it needs a vision model.
  ollama: {
    label: 'Ollama Cloud', blurb: 'Big hosted models. Straight to ollama.com with an Ollama API key, or through Ollama on this computer.', billing: 'plan', ollama: 'cloud',
    routes: {
      direct: { label: 'Direct to ollama.com (API key)', address: OLLAMA_CLOUD_BASE, keyEnv: 'OLLAMA_API_KEY', defaults: OLLAMA_DIRECT_DEFAULTS },
      'local-app': { label: 'Through Ollama on this computer (signed in)', address: null, defaults: OLLAMA_APP_DEFAULTS },
    },
    defaults: OLLAMA_DIRECT_DEFAULTS,
    known: [],
  },
  // One small model that sees images and calls tools covers all four agents, so only one download and one model in memory.
  'ollama-local': {
    label: 'Local model', blurb: 'A model on this computer through Ollama. No internet, no key, no cost; slow without a strong graphics card.', billing: 'free', ollama: 'local',
    defaults: { storyEditor: 'qwen3-vl:4b', cutter: 'qwen3-vl:4b', captioner: 'qwen3-vl:4b', critic: 'qwen3-vl:4b' },
    known: [],
    recommend: [
      { model: 'qwen3-vl:4b', size: '3.3 GB', note: 'Sees images and calls tools. The best fit for a laptop with 8 GB or more of free memory.' },
      { model: 'qwen3-vl:2b', size: '1.9 GB', note: 'Same abilities, smaller and faster, weaker at editing judgment. Try it if memory is tight.' },
    ],
  },
  pi: {
    label: 'Pi coding agent', blurb: 'Uses the models you are already logged in to in Pi. No key here.', billing: 'plan',
    defaults: { storyEditor: undefined, cutter: undefined, captioner: undefined, critic: undefined },
    known: [],
  },
};

// The default route's models, as a plain map: it is the shape the editor and its tests read. Ollama Cloud's other route is `defaultsFor`.
export const DEFAULT_MODELS = Object.fromEntries(PROVIDERS.map((p) => [p, PROVIDER_TABLE[p].defaults])) as Record<Provider, Record<LLMRole, string | undefined>>;

/** The default model per agent for a provider; for Ollama Cloud, for the route in use. */
export function defaultsFor(provider: Provider, connection?: OllamaConnection): Record<LLMRole, string | undefined> {
  const routes = PROVIDER_TABLE[provider].routes;
  return routes && connection ? routes[connection].defaults : PROVIDER_TABLE[provider].defaults;
}

// Ollama names its hosted models `name-cloud` or `name:cloud` (and `name:tag-cloud`) when the local app serves them.
export const isCloudModel = (name: string): boolean => /[-:]cloud$/.test(name);

/** The name ollama.com uses: `gpt-oss:120b-cloud` is `gpt-oss:120b`, `kimi-k3.1-pro:cloud` is `kimi-k3.1-pro`. */
export const directModelId = (id: string): string => id.replace(/(?:[-:])cloud$/, '');
/** The name the local app uses for a hosted model: `gpt-oss:120b` is `gpt-oss:120b-cloud`, `kimi-k3.1-pro` is `kimi-k3.1-pro:cloud`. */
export const localAppModelId = (id: string): string => (isCloudModel(id) ? id : id.includes(':') ? `${id}-cloud` : `${id}:cloud`);

export const OPENAI_BASE_URL = 'https://api.openai.com/v1';
export const DEFAULT_OLLAMA_HOST = 'http://127.0.0.1:11434';
export const DEFAULT_TIMEOUT_MS = 300_000;

// The environment variables the LLM layer reads. A process that starts the editor for a job passes exactly these on.
// The render, probe and ASR children never get them (proc.ts).
export const ROLE_MODEL_ENV: Record<LLMRole, string> = { storyEditor: 'MAESTRO_MODEL_STORY_EDITOR', cutter: 'MAESTRO_MODEL_CUTTER', captioner: 'MAESTRO_MODEL_CAPTIONER', critic: 'MAESTRO_MODEL_CRITIC' };
export const LLM_ENV_KEYS = ['MAESTRO_LLM', 'MAESTRO_MODEL', ...Object.values(ROLE_MODEL_ENV), 'MAESTRO_LLM_TIMEOUT_MS', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'OLLAMA_HOST', 'OLLAMA_API_KEY', 'OLLAMA_CLOUD_VIA'] as const;

// `model` is one id for every role (MAESTRO_MODEL); `models` names single roles and wins over it.
interface Base { model?: string; models?: Partial<Record<LLMRole, string>>; timeoutMs: number }
export type LLMConfig =
  | (Base & { provider: 'anthropic'; apiKey?: string })
  | (Base & { provider: 'openai'; apiKey?: string; baseUrl: string })
  // The key exists only on the direct route, whose base is the one fixed ollama.com address; the local-app route has no key field at all.
  | (Base & { provider: 'ollama'; connection: 'direct'; apiKey?: string; baseUrl: string })
  | (Base & { provider: 'ollama'; connection: 'local-app'; baseUrl: string })
  | (Base & { provider: 'ollama-local'; baseUrl: string })   // baseUrl ends in /v1
  | (Base & { provider: 'pi' | 'chatgpt' });

// ChatGPT model ids are kept bare. `openai-codex/gpt-6-sol` is accepted and means the same, so a pasted Pi id cannot split
// one model into two spellings. Ollama Cloud ids follow the route: the direct one has no `-cloud` / `:cloud` suffix and the
// local app's has it, so an id pasted from the other route means the same model. Other ids pass through.
export function canonicalModel(provider: Provider, id: string, connection?: OllamaConnection): string {
  const pi = PROVIDER_TABLE[provider].piProvider;
  if (pi) return id.startsWith(`${pi}/`) ? id.slice(pi.length + 1) : id;
  if (provider === 'ollama' && connection) return connection === 'direct' ? directModelId(id) : localAppModelId(id);
  return id;
}

export function modelFor(config: LLMConfig, role: LLMRole): string | undefined {
  const connection = config.provider === 'ollama' ? config.connection : undefined;
  const id = config.models?.[role] ?? config.model ?? defaultsFor(config.provider, connection)[role];
  return id === undefined ? id : canonicalModel(config.provider, id, connection);
}

/** The value for Pi's `--model`: ChatGPT ids always carry their Pi provider, so a bare id can never run on another login. */
export function piModelId(config: LLMConfig, role: LLMRole): string | undefined {
  const id = modelFor(config, role);
  const pi = PROVIDER_TABLE[config.provider].piProvider;
  return id !== undefined && pi ? `${pi}/${id}` : id;
}

function parseProvider(v: string): Provider {
  const p = v.trim().toLowerCase();
  if ((PROVIDERS as readonly string[]).includes(p)) return p as Provider;
  throw new Error(`unknown LLM provider "${v}": use one of ${PROVIDERS.join(', ')} (set MAESTRO_LLM or --llm)`);
}

/** A trailing slash and a trailing `/v1` are not part of a server's address: `https://ollama.com`, `https://ollama.com/` and `https://ollama.com/v1` are one address. */
export const stripV1 = (pathname: string): string => pathname.replace(/\/+$/, '').replace(/\/v1$/i, '');

// "127.0.0.1:11434", "http://host:11434/" and "http://host:11434/v1" all work (the last two as the ollama CLI would take them, the third as the OpenAI-style base).
export function ollamaBase(host: string): string {
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(host) ? host : `http://${host}`;
  let url: URL;
  try { url = new URL(withScheme); } catch { throw new Error(`OLLAMA_HOST "${host}" is not a host or URL`); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error(`OLLAMA_HOST "${host}" must be http or https`);
  return `${url.origin}${stripV1(url.pathname)}/v1`;
}

// 127.0.0.0/8, ::1 and localhost: a server on this computer.
export function isLoopbackHost(host: string): boolean {
  const h = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(host) ? host : `http://${host}`).hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return h === 'localhost' || h === '::1' || /^127(\.\d{1,3}){3}$/.test(h);
}

/** `OLLAMA_CLOUD_VIA`: `direct`, or `local` / `local-app`. Unset, the route follows OLLAMA_HOST: a host set means the app on that host (as before), none or ollama.com means direct. */
export function ollamaConnection(env: Record<string, string | undefined>): OllamaConnection {
  const via = env.OLLAMA_CLOUD_VIA?.trim().toLowerCase();
  if (via === 'direct') return 'direct';
  if (via === 'local' || via === 'local-app') return 'local-app';
  if (via) throw new Error(`OLLAMA_CLOUD_VIA "${env.OLLAMA_CLOUD_VIA}" must be direct or local`);
  const host = env.OLLAMA_HOST?.trim();
  if (!host) return 'direct';
  try { return new URL(ollamaBase(host)).origin === OLLAMA_CLOUD_ORIGIN ? 'direct' : 'local-app'; } catch { return 'local-app'; }
}

/** How a live edit on the provider the environment names is charged. A name that is not a provider is treated as per-call, the strictest. */
export function billingFor(env: Record<string, string | undefined>): Billing {
  const p = (env.MAESTRO_LLM?.trim() || 'anthropic').toLowerCase();
  return (PROVIDERS as readonly string[]).includes(p) ? PROVIDER_TABLE[p as Provider].billing : 'per-call';
}

export function parseLLMConfig(env: Record<string, string | undefined>, flags: { provider?: string } = {}): LLMConfig {
  const provider = parseProvider(flags.provider ?? (env.MAESTRO_LLM || 'anthropic'));
  const model = env.MAESTRO_MODEL?.trim() || undefined;
  let timeoutMs = DEFAULT_TIMEOUT_MS;
  if (env.MAESTRO_LLM_TIMEOUT_MS) {
    timeoutMs = Number(env.MAESTRO_LLM_TIMEOUT_MS);
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1000) throw new Error(`MAESTRO_LLM_TIMEOUT_MS must be a whole number of milliseconds, at least 1000, got "${env.MAESTRO_LLM_TIMEOUT_MS}"`);
  }
  const models: Partial<Record<LLMRole, string>> = {};
  for (const r of LLM_ROLES) { const m = env[ROLE_MODEL_ENV[r]]?.trim(); if (m) models[r] = m; }
  const base = { model, ...(Object.keys(models).length ? { models } : {}), timeoutMs };
  switch (provider) {
    case 'anthropic': return { ...base, provider, apiKey: env.ANTHROPIC_API_KEY || undefined };
    case 'openai': return { ...base, provider, apiKey: env.OPENAI_API_KEY || undefined, baseUrl: OPENAI_BASE_URL };
    case 'ollama': {
      if (ollamaConnection(env) === 'direct') return { ...base, provider, connection: 'direct', apiKey: env.OLLAMA_API_KEY?.trim() || undefined, baseUrl: OLLAMA_CLOUD_BASE };
      const host = env.OLLAMA_HOST?.trim() || DEFAULT_OLLAMA_HOST;
      const baseUrl = ollamaBase(host);
      if (new URL(baseUrl).origin === OLLAMA_CLOUD_ORIGIN) throw new Error(`OLLAMA_HOST "${host}" is ollama.com itself. Use the direct connection with an Ollama API key (unset OLLAMA_CLOUD_VIA or set it to direct).`);
      return { ...base, provider, connection: 'local-app', baseUrl };
    }
    case 'ollama-local': {
      const host = env.OLLAMA_HOST?.trim() || DEFAULT_OLLAMA_HOST;
      const baseUrl = ollamaBase(host);
      if (!isLoopbackHost(host)) throw new Error(`the local model must run on this computer, but OLLAMA_HOST "${host}" is another machine. Use a host such as 127.0.0.1:11434, or choose Ollama Cloud.`);
      return { ...base, provider, baseUrl };
    }
    case 'pi':
    case 'chatgpt': return { ...base, provider };
  }
}
