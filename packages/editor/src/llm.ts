// The live LLM seam: one forced call whose input is the answer, on the provider chosen in llm-config.ts.
// This file and proc.ts are the only editor code that reads the environment. Every provider's answer passes through
// the same checkShape here, so a model that ignores the forced call and writes JSON text is accepted only if it fits.
import { readFileSync } from 'node:fs';
import type Anthropic from '@anthropic-ai/sdk';
import { LLM_ROLES, parseLLMConfig, piModelId, PROVIDER_TABLE, PROVIDERS, resolveRole } from './llm-config.ts';
import type { LLMConfig, Provider, RoleTarget, TargetOf } from './llm-config.ts';
import { chatComplete, listOllamaModels } from './llm-openai.ts';
import { piComplete, piEnv } from './llm-pi.ts';
import { checkShape } from './schema.ts';
import type { Schema } from './schema.ts';
import { run } from './proc.ts';
import type { LLM, LLMRequest, LLMRole } from './types.ts';

export * from './llm-config.ts';

// Read the environment once, at the boundary. Throws a clear message for an unknown provider or a bad value.
export function loadLLMConfig(flags: { provider?: string } = {}): LLMConfig {
  return parseLLMConfig(process.env, flags);
}

export function liveLLM(config: LLMConfig = loadLLMConfig()): LLM {
  // One adapter per provider, made the first time an agent that uses it asks, so a run never loads an SDK it does not call.
  const adapters = new Map<Provider, Complete>();
  const complete = (req: LLMRequest): Promise<unknown> => {
    const target = resolveRole(config, req.role);
    let adapter = adapters.get(target.provider);
    if (!adapter) adapters.set(target.provider, adapter = ADAPTERS[target.provider]() as Complete);
    return adapter(target, req, config.timeoutMs);
  };
  return async (req: LLMRequest) => {
    for (let attempt = 1; ; attempt++) {
      try {
        const answer = await complete(req);
        checkShape(req.schema as Schema, answer);
        return answer;
      } catch (e) {
        // Models now and then skip the forced call or bend the shape; one fresh ask fixes most. Transport errors are not retried.
        if (attempt === 2 || !isBadAnswer((e as Error).message)) throw e;
      }
    }
  };
}

// shortcut: matches the adapters' own error messages; give answer errors a class if a third kind appears.
const BAD_ANSWER = /no JSON object|did not call the submit tool|malformed result|arguments are not JSON/;

/** Did the model answer, but not in the asked shape? Anything else (no connection, an HTTP error, a timeout) is not the model's doing. */
export const isBadAnswer = (message: string): boolean => BAD_ANSWER.test(message);

type Complete = (target: RoleTarget, req: LLMRequest, timeoutMs: number) => Promise<unknown>;
type Adapter<P extends Provider> = (target: TargetOf<P>, req: LLMRequest, timeoutMs: number) => Promise<unknown>;

const piAdapter = (target: TargetOf<'pi' | 'chatgpt'>, req: LLMRequest, timeoutMs: number): Promise<unknown> => piComplete({ model: piModelId(target), timeoutMs }, req, process.env);

const ADAPTERS: { [P in Provider]: () => Adapter<P> } = {
  anthropic,
  openai: () => async (t, req, timeoutMs) => {
    if (!t.apiKey) throw new Error('OPENAI_API_KEY is not set. Export it to run the agents on OpenAI (the Archivist step needs no key).');
    return chatComplete({ baseUrl: t.baseUrl, apiKey: t.apiKey, model: t.model, timeoutMs, tokenParam: 'max_completion_tokens' }, req);
  },
  ollama: () => async (t, req, timeoutMs) => {
    // The key exists only on the direct route, and resolveRole pins that route to the fixed ollama.com address.
    if (t.connection === 'direct' && !t.apiKey) throw new Error('OLLAMA_API_KEY is not set. Create a key at ollama.com (Settings, Keys), or choose the connection through Ollama on this computer.');
    return chatComplete({ baseUrl: t.baseUrl, ...(t.connection === 'direct' ? { apiKey: t.apiKey } : {}), model: t.model, timeoutMs, tokenParam: 'max_tokens' }, req);
  },
  'ollama-local': () => (t, req, timeoutMs) => chatComplete({ baseUrl: t.baseUrl, model: t.model, timeoutMs, tokenParam: 'max_tokens' }, req),
  chatgpt: () => piAdapter,
  pi: () => piAdapter,
};

function anthropic(): Adapter<'anthropic'> {
  let client: Anthropic | undefined;
  return async (t, req, timeoutMs) => {
    if (!t.apiKey) {
      throw new Error('ANTHROPIC_API_KEY is not set. Export it to run the LLM agents (the Archivist step needs no key).');
    }
    // Loaded here, not at the top, so a run that never calls a live model never loads the provider SDK.
    client ??= new (await import('@anthropic-ai/sdk')).default({ apiKey: t.apiKey, timeout: timeoutMs, baseURL: 'https://api.anthropic.com' });   // pinned: the SDK otherwise follows ANTHROPIC_BASE_URL with the key
    const content: Anthropic.ContentBlockParam[] = (req.images ?? []).map((img) => ({
      type: 'image',
      source: { type: 'base64', media_type: 'image/jpeg', data: readFileSync(img.path).toString('base64') },
    }));
    content.push({ type: 'text', text: req.prompt });
    const res = await client.messages.create({
      model: t.model,
      max_tokens: 8192,
      system: req.system,
      messages: [{ role: 'user', content }],
      tools: [{ name: 'submit', description: 'Submit your answer.', input_schema: req.schema as Anthropic.Tool.InputSchema }],
      tool_choice: { type: 'tool', name: 'submit' },
    });
    const block = res.content.find((b) => b.type === 'tool_use');
    if (!block || block.type !== 'tool_use') throw new Error(`${t.model} did not call the submit tool`);
    return block.input;
  };
}

// `pi auth check` prints ready, not_ready or invalid. First without refreshing, so a check has no side effects; an access token
// that has only expired shows as not ready there, so a failure is asked once more with the refresh Pi does before a call.
async function piReady(target: string[], env: Record<string, string>): Promise<boolean> {
  for (const extra of [['--no-refresh'], []]) {
    const out = await run('pi', ['auth', 'check', ...target, ...extra], { env }).then((r) => r.stdout, () => '');
    if (/^ready\b/.test(out.trim())) return true;
  }
  return false;
}

export interface LLMStatus { provider: Provider; ok: boolean; detail: string; missing?: string[] }

// Can this provider be used right now, for the models the agents that use it run? Never throws and never calls a model. A UI can
// show `detail` as is. A provider no agent uses is checked for its connection alone, so a Settings page can say what each is.
export async function checkLLM(config: LLMConfig, provider: Provider): Promise<LLMStatus> {
  const status = (ok: boolean, detail: string, missing?: string[]): LLMStatus => ({ provider, ok, detail, ...(missing ? { missing } : {}) });
  try {
    const roles = LLM_ROLES.filter((r) => config.roles[r].provider === provider);
    const targets = (roles.length ? roles : [LLM_ROLES[0]!]).map((r) => resolveRole(config, r, { ...config.roles[r], provider }));
    const first = targets[0]!;
    const models = roles.length ? [...new Set(targets.map((t) => t.model))] : [];
    switch (first.provider) {
      case 'anthropic': return first.apiKey ? status(true, 'ANTHROPIC_API_KEY is set') : status(false, 'ANTHROPIC_API_KEY is not set');
      case 'openai': return first.apiKey ? status(true, 'OPENAI_API_KEY is set') : status(false, 'OPENAI_API_KEY is not set');
      case 'ollama':
      case 'ollama-local': {
        const direct = first.provider === 'ollama' && first.connection === 'direct';
        // The direct route needs a key to run, so say so before touching the network. The listing is public: the key is never sent here.
        if (first.provider === 'ollama' && first.connection === 'direct' && !first.apiKey) return status(false, 'OLLAMA_API_KEY is not set. Create a key at ollama.com (Settings, Keys) and add it here.');
        const host = first.baseUrl.replace(/\/v1$/, '');
        const have = await listOllamaModels(first.baseUrl, Math.min(config.timeoutMs, 5000)).catch((e: unknown) => {
          throw new Error(direct ? `ollama.com is not reachable (${e instanceof Error ? e.message : e}).` : `Ollama is not reachable at ${host} (${e instanceof Error ? e.message : e}). Start it with "ollama serve", or set OLLAMA_HOST.`);
        });
        const missing = models.filter((m) => !have.includes(m!)) as string[];
        if (direct) {
          const keyed = 'An Ollama API key is set (it is checked when a model is called, not here)';
          return missing.length ? status(true, `${host} is reachable. ${keyed}. Models not listed there: ${missing.join(', ')}`, missing) : status(true, `${host} is reachable${roles.length ? ' with every model the agents use' : ''}. ${keyed}`);
        }
        if (!missing.length) return status(true, `Ollama is up at ${host}${roles.length ? ' with every model the agents use' : ''}`);
        // A local model that is not downloaded cannot run. A cloud model Ollama has not listed yet may still be served.
        return first.provider === 'ollama-local'
          ? status(false, `Ollama is up at ${host}, but these models are not downloaded: ${missing.join(', ')}`, missing)
          : status(true, `Ollama is up at ${host}; models not listed there yet: ${missing.join(', ')}`, missing);
      }
      case 'pi':
      case 'chatgpt': {
        const env = piEnv(process.env);
        await run('pi', ['--version'], { env }).catch((e: unknown) => {
          throw new Error(/ENOENT|not found/i.test(String(e)) ? 'the pi binary is not on PATH' : `pi did not start: ${e instanceof Error ? e.message : e}`);
        });
        const login = PROVIDER_TABLE[first.provider].piProvider;
        if (login) {
          return await piReady(['--provider', login], env)
            ? status(true, `pi is installed and you are signed in to ChatGPT (${login})`)
            : status(false, `You are not signed in to ChatGPT in Pi. In a terminal run "pi auth login ${login}" and finish the sign-in in the browser (or start "pi", type /login and pick ChatGPT). Then test again.`);
        }
        const named = models.filter((m): m is string => !!m?.includes('/'));
        if (!named.length) return status(true, 'pi is installed; it will use the model its own settings pick (set MAESTRO_MODEL=provider/id to choose one)');
        for (const m of named) if (!await piReady(['--model', m], env)) return status(false, `pi is installed but not ready for ${m}: run "pi auth login"`);
        return status(true, `pi is installed and logged in for ${named.join(', ')}`);
      }
    }
  } catch (e) {
    return status(false, e instanceof Error ? e.message : String(e));
  }
}

export interface RoleStatus { role: LLMRole; provider: Provider; model: string | null; ok: boolean; detail: string }

/** Every provider an agent uses, checked once, and each agent's own reading of it. Never calls a model. */
export async function checkAll(config: LLMConfig): Promise<{ byProvider: Partial<Record<Provider, LLMStatus>>; roles: Record<LLMRole, RoleStatus> }> {
  const used = PROVIDERS.filter((p) => LLM_ROLES.some((r) => config.roles[r].provider === p));
  const byProvider: Partial<Record<Provider, LLMStatus>> = Object.fromEntries(await Promise.all(used.map(async (p) => [p, await checkLLM(config, p)] as const)));
  const roles = Object.fromEntries(LLM_ROLES.map((role) => {
    const { provider } = config.roles[role];
    const st = byProvider[provider]!;
    const model = resolveRole(config, role).model ?? null;
    // A local model that is missing fails only the agents that run it; the rest of that provider is fine.
    const ok = st.ok || (st.missing !== undefined && model !== null && !st.missing.includes(model) && !/not reachable/.test(st.detail));
    return [role, { role, provider, model, ok, detail: st.detail }];
  })) as Record<LLMRole, RoleStatus>;
  return { byProvider, roles };
}

/** One line naming each provider that is not ready and why, or null when every one is. */
export function notReady(statuses: Iterable<{ provider: Provider; ok: boolean; detail: string }>): string | null {
  const bad = [...statuses].filter((s) => !s.ok);
  return bad.length ? bad.map((s) => `${PROVIDER_TABLE[s.provider].label}: ${s.detail}`).join('; ') : null;
}
