// The live LLM seam: one forced call whose input is the answer, on the provider chosen in llm-config.ts.
// This file and proc.ts are the only editor code that reads the environment. Every provider's answer passes through
// the same checkShape here, so a model that ignores the forced call and writes JSON text is accepted only if it fits.
import { readFileSync } from 'node:fs';
import type Anthropic from '@anthropic-ai/sdk';
import { LLM_ROLES, modelFor, OLLAMA_CLOUD_ORIGIN, parseLLMConfig, piModelId, PROVIDER_TABLE } from './llm-config.ts';
import type { LLMConfig } from './llm-config.ts';
import { chatComplete, listOllamaModels } from './llm-openai.ts';
import { piComplete, piEnv } from './llm-pi.ts';
import { checkShape } from './schema.ts';
import type { Schema } from './schema.ts';
import { run } from './proc.ts';
import type { LLM, LLMRequest } from './types.ts';

export * from './llm-config.ts';

// Read the environment once, at the boundary. Throws a clear message for an unknown provider or a bad value.
export function loadLLMConfig(flags: { provider?: string } = {}): LLMConfig {
  return parseLLMConfig(process.env, flags);
}

export function liveLLM(config: LLMConfig = loadLLMConfig()): LLM {
  const complete = adapter(config);
  return async (req: LLMRequest) => {
    for (let attempt = 1; ; attempt++) {
      try {
        const answer = await complete(req);
        checkShape(req.schema as Schema, answer);
        return answer;
      } catch (e) {
        // Models now and then skip the forced call or bend the shape; one fresh ask fixes most. Transport errors are not retried.
        if (attempt === 2 || !BAD_ANSWER.test((e as Error).message)) throw e;
      }
    }
  };
}

// shortcut: matches the adapters' own error messages; give answer errors a class if a third kind appears.
const BAD_ANSWER = /no JSON object|did not call the submit tool|malformed result|arguments are not JSON/;

function adapter(config: LLMConfig): (req: LLMRequest) => Promise<unknown> {
  switch (config.provider) {
    case 'anthropic': return anthropic(config);
    case 'openai': {
      return (req) => {
        if (!config.apiKey) throw new Error('OPENAI_API_KEY is not set. Export it to run the agents on OpenAI (the Archivist step needs no key).');
        return chatComplete({ baseUrl: config.baseUrl, apiKey: config.apiKey, model: modelFor(config, req.role)!, timeoutMs: config.timeoutMs, tokenParam: 'max_completion_tokens' }, req);
      };
    }
    case 'ollama': {
      if (config.connection === 'local-app') return (req) => chatComplete({ baseUrl: config.baseUrl, model: modelFor(config, req.role)!, timeoutMs: config.timeoutMs, tokenParam: 'max_tokens' }, req);
      return (req) => {
        if (!config.apiKey) throw new Error('OLLAMA_API_KEY is not set. Create a key at ollama.com (Settings, Keys), or choose the connection through Ollama on this computer.');
        // The only place the Ollama key is attached: the exact ollama.com origin, never a host the user typed.
        if (new URL(config.baseUrl).origin !== OLLAMA_CLOUD_ORIGIN) throw new Error(`the Ollama key is only sent to ${OLLAMA_CLOUD_ORIGIN}, not ${new URL(config.baseUrl).origin}`);
        return chatComplete({ baseUrl: config.baseUrl, apiKey: config.apiKey, model: modelFor(config, req.role)!, timeoutMs: config.timeoutMs, tokenParam: 'max_tokens' }, req);
      };
    }
    case 'ollama-local':
      return (req) => chatComplete({ baseUrl: config.baseUrl, model: modelFor(config, req.role)!, timeoutMs: config.timeoutMs, tokenParam: 'max_tokens' }, req);
    case 'pi':
    case 'chatgpt':
      return (req) => piComplete({ model: piModelId(config, req.role), timeoutMs: config.timeoutMs }, req, process.env);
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

// `pi auth check` prints ready, not_ready or invalid. First without refreshing, so a check has no side effects; an access token
// that has only expired shows as not ready there, so a failure is asked once more with the refresh Pi does before a call.
async function piReady(target: string[], env: Record<string, string>): Promise<boolean> {
  for (const extra of [['--no-refresh'], []]) {
    const out = await run('pi', ['auth', 'check', ...target, ...extra], { env }).then((r) => r.stdout, () => '');
    if (/^ready\b/.test(out.trim())) return true;
  }
  return false;
}

export interface LLMStatus { provider: LLMConfig['provider']; ok: boolean; detail: string; missing?: string[] }

// Can this provider be used right now? Never throws and never calls a model. A UI can show `detail` as is.
export async function checkLLM(config: LLMConfig): Promise<LLMStatus> {
  const { provider } = config;
  const status = (ok: boolean, detail: string, missing?: string[]): LLMStatus => ({ provider, ok, detail, ...(missing ? { missing } : {}) });
  try {
    switch (config.provider) {
      case 'anthropic': return config.apiKey ? status(true, 'ANTHROPIC_API_KEY is set') : status(false, 'ANTHROPIC_API_KEY is not set');
      case 'openai': return config.apiKey ? status(true, 'OPENAI_API_KEY is set') : status(false, 'OPENAI_API_KEY is not set');
      case 'ollama':
      case 'ollama-local': {
        const direct = config.provider === 'ollama' && config.connection === 'direct';
        // The direct route needs a key to run, so say so before touching the network. The listing is public: the key is never sent here.
        if (direct && !config.apiKey) return status(false, 'OLLAMA_API_KEY is not set. Create a key at ollama.com (Settings, Keys) and add it here.');
        const host = config.baseUrl.replace(/\/v1$/, '');
        const have = await listOllamaModels(config.baseUrl, Math.min(config.timeoutMs, 5000)).catch((e: unknown) => {
          throw new Error(direct ? `ollama.com is not reachable (${e instanceof Error ? e.message : e}).` : `Ollama is not reachable at ${host} (${e instanceof Error ? e.message : e}). Start it with "ollama serve", or set OLLAMA_HOST.`);
        });
        const want = [...new Set(LLM_ROLES.map((r) => modelFor(config, r)!))];
        const missing = want.filter((m) => !have.includes(m));
        if (direct) {
          const keyed = 'An Ollama API key is set (it is checked when a model is called, not here)';
          return missing.length ? status(true, `${host} is reachable. ${keyed}. Models not listed there: ${missing.join(', ')}`, missing) : status(true, `${host} is reachable with every model the agents use. ${keyed}`);
        }
        if (!missing.length) return status(true, `Ollama is up at ${host} with every model the agents use`);
        // A local model that is not downloaded cannot run. A cloud model Ollama has not listed yet may still be served.
        return config.provider === 'ollama-local'
          ? status(false, `Ollama is up at ${host}, but these models are not downloaded: ${missing.join(', ')}`, missing)
          : status(true, `Ollama is up at ${host}; models not listed there yet: ${missing.join(', ')}`, missing);
      }
      case 'pi':
      case 'chatgpt': {
        const env = piEnv(process.env);
        await run('pi', ['--version'], { env }).catch((e: unknown) => {
          throw new Error(/ENOENT|not found/i.test(String(e)) ? 'the pi binary is not on PATH' : `pi did not start: ${e instanceof Error ? e.message : e}`);
        });
        const login = PROVIDER_TABLE[config.provider].piProvider;
        if (login) {
          return await piReady(['--provider', login], env)
            ? status(true, `pi is installed and you are signed in to ChatGPT (${login})`)
            : status(false, `You are not signed in to ChatGPT in Pi. In a terminal run "pi auth login ${login}" and finish the sign-in in the browser (or start "pi", type /login and pick ChatGPT). Then test again.`);
        }
        if (!config.model?.includes('/')) return status(true, 'pi is installed; it will use the model its own settings pick (set MAESTRO_MODEL=provider/id to choose one)');
        return await piReady(['--model', config.model], env) ? status(true, `pi is installed and logged in for ${config.model}`) : status(false, `pi is installed but not ready for ${config.model}: run "pi auth login"`);
      }
    }
  } catch (e) {
    return status(false, e instanceof Error ? e.message : String(e));
  }
}
