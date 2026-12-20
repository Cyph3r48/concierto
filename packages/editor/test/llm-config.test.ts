import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agentModel, billingForConfig, canonicalModel, DEFAULT_MODELS, defaultsFor, directModelId, isCloudModel, LLM_ENV_KEYS, LLM_ROLES, localAppModelId, OLLAMA_CLOUD_BASE, ollamaBase, ollamaConnection, parseLLMConfig, parseRoles, parseRoleSpec, PROVIDER_TABLE, PROVIDERS, resolveRole } from '../src/llm.ts';
import { workerEnv } from '../src/proc.ts';

const target = (env: Record<string, string>, role: (typeof LLM_ROLES)[number] = 'cutter') => resolveRole(parseLLMConfig(env), role);
const model = (env: Record<string, string>, role: (typeof LLM_ROLES)[number] = 'cutter') => target(env, role).model;

test('the provider defaults to anthropic with today\'s models, and every provider has a default for every role', () => {
  const c = parseLLMConfig({});
  assert.deepEqual(LLM_ROLES.map((r) => c.roles[r]), LLM_ROLES.map(() => ({ provider: 'anthropic', model: undefined })));
  assert.deepEqual(LLM_ROLES.map((r) => DEFAULT_MODELS.anthropic[r]), ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-opus-5-5']);
  for (const p of Object.keys(DEFAULT_MODELS) as (keyof typeof DEFAULT_MODELS)[]) assert.deepEqual(Object.keys(DEFAULT_MODELS[p]).sort(), [...LLM_ROLES].sort());
});

test('an unknown provider is rejected by name, the flag beats the environment, and MAESTRO_MODEL overrides the defaults', () => {
  assert.throws(() => parseLLMConfig({ MAESTRO_LLM: 'gemini' }), /unknown LLM provider "gemini".*anthropic, openai, chatgpt, ollama, ollama-local, pi/);
  assert.throws(() => parseLLMConfig({}, { provider: 'nope' }), /unknown LLM provider "nope"/);
  assert.equal(parseLLMConfig({ MAESTRO_LLM: 'openai' }, { provider: 'pi' }).roles.critic.provider, 'pi');
  assert.equal(parseLLMConfig({ MAESTRO_LLM: ' OpenAI ' }).roles.critic.provider, 'openai');
  assert.equal(model({ MAESTRO_LLM: 'pi', MAESTRO_MODEL: 'openai-codex/gpt-6-sol' }), 'openai-codex/gpt-6-sol');
  assert.equal(model({ MAESTRO_LLM: 'openai', MAESTRO_MODEL: 'gpt-test' }), 'gpt-test');
  assert.throws(() => parseLLMConfig({ MAESTRO_LLM_TIMEOUT_MS: 'soon' }), /MAESTRO_LLM_TIMEOUT_MS/);
});

test('OLLAMA_HOST takes a bare host:port or a URL, and the OpenAI base URL is fixed', () => {
  const base = (env: Record<string, string>) => (target({ MAESTRO_LLM: 'ollama', OLLAMA_CLOUD_VIA: 'local', ...env }) as { baseUrl: string }).baseUrl;
  assert.equal(base({}), 'http://127.0.0.1:11434/v1');
  assert.equal(base({ OLLAMA_HOST: '10.0.0.5:11434' }), 'http://10.0.0.5:11434/v1');
  assert.equal(base({ OLLAMA_HOST: 'https://ollama.example/' }), 'https://ollama.example/v1');
  assert.throws(() => base({ OLLAMA_HOST: 'ftp://x' }), /http or https/);
  assert.equal((target({ MAESTRO_LLM: 'openai', OPENAI_API_KEY: 'k' }) as { baseUrl: string }).baseUrl, 'https://api.openai.com/v1');
});

test('the provider variables never reach a render, probe or ASR worker', () => {
  const env = workerEnv(Object.fromEntries([['PATH', '/usr/bin'], ...LLM_ENV_KEYS.map((k) => [k, 'planted'])]));
  for (const k of LLM_ENV_KEYS) assert.equal(k in env, false, `${k} reached a worker`);
});


test('the provider table has a row for every provider, and a local model needs no key and sees images by default', () => {
  assert.deepEqual(Object.keys(PROVIDER_TABLE).sort(), [...PROVIDERS].sort());
  assert.equal(PROVIDER_TABLE['ollama-local'].keyEnv, undefined);
  assert.ok(PROVIDER_TABLE['ollama-local'].recommend?.some((r) => r.model === DEFAULT_MODELS['ollama-local'].critic));
  assert.equal(isCloudModel('gpt-oss:20b-cloud'), true);
  assert.equal(isCloudModel('kimi-k3.1-pro:cloud'), true);
  assert.equal(isCloudModel('qwen3-vl:4b'), false);
});

test('ollama-local reads OLLAMA_HOST like ollama but refuses another machine', () => {
  const t = target({ MAESTRO_LLM: 'ollama-local' }, 'critic');
  assert.equal(t.provider, 'ollama-local');
  assert.equal((t as { baseUrl: string }).baseUrl, 'http://127.0.0.1:11434/v1');
  assert.equal(t.model, 'qwen3-vl:4b');
  for (const ok of ['localhost:11434', '127.0.0.2:11434', 'http://[::1]:11434']) assert.doesNotThrow(() => parseLLMConfig({ MAESTRO_LLM: 'ollama-local', OLLAMA_HOST: ok }), ok);
  for (const bad of ['10.0.0.5:11434', 'https://ollama.example', '127.0.0.1.evil.example:11434']) assert.throws(() => parseLLMConfig({ MAESTRO_LLM: 'ollama-local', OLLAMA_HOST: bad }), /must run on this computer/, bad);
  assert.doesNotThrow(() => parseLLMConfig({ MAESTRO_LLM: 'ollama', OLLAMA_HOST: '10.0.0.5:11434' }));
});

test('a role\'s own model beats MAESTRO_MODEL, which beats the default', () => {
  const c = parseLLMConfig({ MAESTRO_LLM: 'openai', MAESTRO_MODEL: 'gpt-5-mini', MAESTRO_MODEL_CRITIC: 'gpt-5' });
  assert.deepEqual(LLM_ROLES.map((r) => resolveRole(c, r).model), ['gpt-5-mini', 'gpt-5-mini', 'gpt-5-mini', 'gpt-5']);
  assert.equal(model({ MAESTRO_LLM: 'openai', MAESTRO_MODEL_CUTTER: ' gpt-5-nano ' }), 'gpt-5-nano');
  assert.equal(model({ MAESTRO_LLM: 'openai' }), 'gpt-5-mini');
});

test('an Ollama address is accepted with or without /v1 and a trailing slash, and never doubles it', () => {
  for (const host of ['10.0.0.5:11434', 'http://10.0.0.5:11434', 'http://10.0.0.5:11434/', 'http://10.0.0.5:11434/v1', 'http://10.0.0.5:11434/v1/', '10.0.0.5:11434/v1']) assert.equal(ollamaBase(host), 'http://10.0.0.5:11434/v1', host);
  assert.equal(ollamaBase('https://proxy.example/ollama/v1'), 'https://proxy.example/ollama/v1');
  assert.equal(ollamaBase('https://proxy.example/ollama'), 'https://proxy.example/ollama/v1');
  assert.equal((target({ MAESTRO_LLM: 'ollama-local', OLLAMA_HOST: 'http://127.0.0.1:11434/v1' }) as { baseUrl: string }).baseUrl, 'http://127.0.0.1:11434/v1');
  assert.equal((target({ MAESTRO_LLM: 'ollama', OLLAMA_HOST: 'https://ollama.com/v1' }) as { baseUrl: string }).baseUrl, OLLAMA_CLOUD_BASE);
});

test('Ollama Cloud is direct to ollama.com by default, and the local app only when asked or when OLLAMA_HOST names one', () => {
  const direct = target({ MAESTRO_LLM: 'ollama', OLLAMA_API_KEY: ' key-abc-123 ' });
  assert.deepEqual([direct.provider, (direct as { connection: string }).connection, (direct as { baseUrl: string }).baseUrl, (direct as { apiKey?: string }).apiKey], ['ollama', 'direct', 'https://ollama.com/v1', 'key-abc-123']);
  assert.equal((target({ MAESTRO_LLM: 'ollama' }) as { apiKey?: string }).apiKey, undefined);
  // The env that worked before keeps working: a host set means the app on that host.
  assert.equal(ollamaConnection({ OLLAMA_HOST: '127.0.0.1:11434' }), 'local-app');
  assert.equal(ollamaConnection({ OLLAMA_HOST: 'https://ollama.com' }), 'direct');
  assert.equal(ollamaConnection({ OLLAMA_HOST: 'https://ollama.com/v1', OLLAMA_CLOUD_VIA: 'direct' }), 'direct');
  assert.equal(ollamaConnection({ OLLAMA_HOST: '127.0.0.1:11434', OLLAMA_CLOUD_VIA: 'direct' }), 'direct');
  assert.equal(ollamaConnection({ OLLAMA_CLOUD_VIA: ' Local ' }), 'local-app');
  assert.throws(() => ollamaConnection({ OLLAMA_CLOUD_VIA: 'cloud' }), /must be direct or local/);
  // A bad OLLAMA_CLOUD_VIA stops an edit that uses Ollama Cloud, and only that one.
  assert.throws(() => parseLLMConfig({ MAESTRO_LLM: 'ollama', OLLAMA_CLOUD_VIA: 'cloud' }), /must be direct or local/);
  assert.doesNotThrow(() => parseLLMConfig({ MAESTRO_LLM: 'openai', OLLAMA_CLOUD_VIA: 'cloud' }));
  // Direct ignores a host the user typed: the key can only ever go to ollama.com.
  const pinned = target({ MAESTRO_LLM: 'ollama', OLLAMA_CLOUD_VIA: 'direct', OLLAMA_HOST: 'http://10.0.0.5:11434', OLLAMA_API_KEY: 'key-abc-123' }) as { baseUrl: string };
  assert.equal(pinned.baseUrl, 'https://ollama.com/v1');
  // The local-app route carries no key at all, even with one in the environment, and cannot point at ollama.com.
  const app = target({ MAESTRO_LLM: 'ollama', OLLAMA_CLOUD_VIA: 'local', OLLAMA_API_KEY: 'key-abc-123' });
  assert.equal('apiKey' in app, false);
  assert.throws(() => parseLLMConfig({ MAESTRO_LLM: 'ollama', OLLAMA_CLOUD_VIA: 'local', OLLAMA_HOST: 'https://ollama.com' }), /ollama\.com itself/);
  // ollama-local never gets the key and is unchanged.
  const local = target({ MAESTRO_LLM: 'ollama-local', OLLAMA_API_KEY: 'key-abc-123' });
  assert.equal('apiKey' in local, false);
  assert.equal(JSON.stringify(local).includes('key-abc-123'), false);
  assert.equal((local as { baseUrl: string }).baseUrl, 'http://127.0.0.1:11434/v1');
});

test('the Ollama variables are passed to the edit run, and the defaults are bare for direct and -cloud for the local app', () => {
  assert.ok((LLM_ENV_KEYS as readonly string[]).includes('OLLAMA_API_KEY') && (LLM_ENV_KEYS as readonly string[]).includes('OLLAMA_CLOUD_VIA'));
  const d = defaultsFor('ollama', 'direct');
  const a = defaultsFor('ollama', 'local-app');
  assert.deepEqual(LLM_ROLES.map((r) => d[r]), ['gpt-oss:120b', 'gpt-oss:120b', 'gpt-oss:20b', 'kimi-k3.1-pro']);
  assert.deepEqual(DEFAULT_MODELS.ollama, d);
  // Each route's defaults are the same models under that route's names.
  for (const r of LLM_ROLES) { assert.equal(localAppModelId(d[r]!), a[r]); assert.equal(directModelId(a[r]!), d[r]); }
  assert.deepEqual(LLM_ROLES.map((r) => model({ MAESTRO_LLM: 'ollama' }, r)), LLM_ROLES.map((r) => d[r]));
  assert.deepEqual(LLM_ROLES.map((r) => model({ MAESTRO_LLM: 'ollama', OLLAMA_HOST: '127.0.0.1:11434' }, r)), LLM_ROLES.map((r) => a[r]));
});

test('a pasted Ollama id means the same model on either route: the -cloud / :cloud suffix is dropped for direct and added for the local app', () => {
  for (const [pasted, bare] of [['gpt-oss:120b-cloud', 'gpt-oss:120b'], ['gpt-oss:120b', 'gpt-oss:120b'], ['kimi-k3.1-pro:cloud', 'kimi-k3.1-pro'], ['kimi-k3.1-pro', 'kimi-k3.1-pro'], ['glm-5.3-cloud', 'glm-5.3']]) assert.equal(canonicalModel('ollama', pasted, 'direct'), bare, pasted);
  for (const [pasted, app] of [['gpt-oss:120b', 'gpt-oss:120b-cloud'], ['gpt-oss:120b-cloud', 'gpt-oss:120b-cloud'], ['kimi-k3.1-pro', 'kimi-k3.1-pro:cloud'], ['kimi-k3.1-pro:cloud', 'kimi-k3.1-pro:cloud']]) assert.equal(canonicalModel('ollama', pasted, 'local-app'), app, pasted);
  assert.equal(canonicalModel('ollama', 'gpt-oss:120b-cloud'), 'gpt-oss:120b-cloud');   // no route named: left alone
  assert.equal(canonicalModel('ollama-local', 'qwen3-vl:4b-cloud', 'direct'), 'qwen3-vl:4b-cloud');
  const viaEnv = (env: Record<string, string>) => model({ MAESTRO_LLM: 'ollama', MAESTRO_MODEL_CRITIC: 'kimi-k3.1-pro:cloud', ...env }, 'critic');
  assert.equal(viaEnv({}), 'kimi-k3.1-pro');
  assert.equal(viaEnv({ OLLAMA_CLOUD_VIA: 'local', MAESTRO_MODEL_CRITIC: 'kimi-k3.1-pro' }), 'kimi-k3.1-pro:cloud');
});

test('every provider says how a live edit is charged, and a mix is charged by its strictest agent', () => {
  assert.deepEqual(PROVIDERS.map((p) => [p, PROVIDER_TABLE[p].billing]), [['anthropic', 'per-call'], ['openai', 'per-call'], ['chatgpt', 'plan'], ['ollama', 'plan'], ['ollama-local', 'free'], ['pi', 'plan']]);
  const bill = (env: Record<string, string>) => billingForConfig(parseLLMConfig(env));
  assert.deepEqual(bill({}), { billing: 'per-call', label: 'Claude (billed per use)' });
  assert.equal(bill({ MAESTRO_LLM: 'ollama' }).billing, 'plan');
  assert.equal(bill({ MAESTRO_LLM: ' Ollama-Local ' }).billing, 'free');
  // One per-call agent makes the edit per-call; plan beats free; the label names every provider once, in agent order.
  assert.deepEqual(bill({ MAESTRO_LLM: 'chatgpt', MAESTRO_MODEL_CRITIC: 'anthropic/claude-opus-5-5' }), { billing: 'per-call', label: 'ChatGPT subscription (plan limits), Claude (billed per use)' });
  assert.deepEqual(bill({ MAESTRO_LLM: 'ollama-local', MAESTRO_MODEL_CUTTER: 'chatgpt/gpt-6.1-terra' }), { billing: 'plan', label: 'Local model (free, on this computer), ChatGPT subscription (plan limits)' });
  assert.equal(bill({ MAESTRO_LLM: 'ollama-local', MAESTRO_MODEL_CAPTIONER: 'ollama-local/qwen3-vl:2b' }).billing, 'free');
});

test('parseRoleSpec splits on the first slash only when the text before it is a provider', () => {
  assert.deepEqual(parseRoleSpec('gpt-6.2-sol'), { model: 'gpt-6.2-sol' });
  assert.deepEqual(parseRoleSpec('chatgpt/gpt-6.2-sol'), { provider: 'chatgpt', model: 'gpt-6.2-sol' });
  assert.deepEqual(parseRoleSpec('pi/openai-codex/gpt-6.2-sol'), { provider: 'pi', model: 'openai-codex/gpt-6.2-sol' });
  assert.deepEqual(parseRoleSpec('openai-codex/gpt-6.2-sol'), { model: 'openai-codex/gpt-6.2-sol' });   // Pi's own provider is not ours
  assert.deepEqual(parseRoleSpec('hf.co/user/model:q4'), { model: 'hf.co/user/model:q4' });
  assert.deepEqual(parseRoleSpec(' Ollama / gpt-oss:120b '), { provider: 'ollama', model: 'gpt-oss:120b' });
  assert.deepEqual(parseRoleSpec('ollama-local/qwen3-vl:4b'), { provider: 'ollama-local', model: 'qwen3-vl:4b' });
  assert.deepEqual(parseRoleSpec('anthropic/'), { provider: 'anthropic', model: undefined });   // the provider's default model
  assert.deepEqual(parseRoleSpec('anthropic'), { model: 'anthropic' });   // no slash: a model name, not a provider
  assert.deepEqual(parseRoleSpec('  '), {});
});

test('each agent can name its own provider, and MAESTRO_LLM and MAESTRO_MODEL stand for the rest', () => {
  const roles = parseRoles({
    MAESTRO_LLM: 'chatgpt', MAESTRO_MODEL: 'gpt-6-sol',
    MAESTRO_MODEL_CUTTER: 'ollama/gpt-oss:120b', MAESTRO_MODEL_CAPTIONER: 'ollama-local/qwen3-vl:4b', MAESTRO_MODEL_CRITIC: 'anthropic/',
  });
  assert.deepEqual(roles, {
    storyEditor: { provider: 'chatgpt', model: 'gpt-6-sol' },
    cutter: { provider: 'ollama', model: 'gpt-oss:120b' },   // MAESTRO_MODEL is the default provider's model, not an Ollama one
    captioner: { provider: 'ollama-local', model: 'qwen3-vl:4b' },
    critic: { provider: 'anthropic', model: undefined },
  });
  // A bare agent model stays on the default provider; the agent's own beats MAESTRO_MODEL.
  assert.deepEqual(parseRoles({ MAESTRO_LLM: 'chatgpt', MAESTRO_MODEL: 'gpt-6-sol', MAESTRO_MODEL_CRITIC: 'gpt-6-luna' }).critic, { provider: 'chatgpt', model: 'gpt-6-luna' });
  assert.deepEqual(parseRoles({ MAESTRO_LLM: 'pi', MAESTRO_MODEL_CUTTER: 'pi/openai-codex/gpt-6.2-sol' }).cutter, { provider: 'pi', model: 'openai-codex/gpt-6.2-sol' });
  // The flag is one provider for every agent: a setting naming another provider is dropped, one naming it or none is kept.
  const flagged = parseRoles({ MAESTRO_LLM: 'chatgpt', MAESTRO_MODEL: 'gpt-5', MAESTRO_MODEL_CUTTER: 'anthropic/claude-opus-5-5', MAESTRO_MODEL_CRITIC: 'openai/gpt-5-mini', MAESTRO_MODEL_CAPTIONER: 'gpt-5-nano' }, { provider: 'openai' });
  assert.deepEqual(LLM_ROLES.map((r) => flagged[r]), [{ provider: 'openai', model: 'gpt-5' }, { provider: 'openai', model: 'gpt-5' }, { provider: 'openai', model: 'gpt-5-nano' }, { provider: 'openai', model: 'gpt-5-mini' }]);
  // Mixed config resolves per agent, each by its own provider's rules and defaults.
  const c = parseLLMConfig({ MAESTRO_MODEL_STORY_EDITOR: 'chatgpt/gpt-6.2-sol', MAESTRO_MODEL_CUTTER: 'ollama/gpt-oss:120b-cloud', MAESTRO_MODEL_CRITIC: 'pi/openai-codex/gpt-6.2-sol', OLLAMA_API_KEY: 'key-abc-123' });
  assert.deepEqual(LLM_ROLES.map((r) => { const t = resolveRole(c, r); return [t.provider, t.model]; }), [['chatgpt', 'gpt-6.2-sol'], ['ollama', 'gpt-oss:120b'], ['anthropic', 'claude-haiku-5-5'], ['pi', 'openai-codex/gpt-6.2-sol']]);
  assert.equal(agentModel(c.connections, 'cutter', { provider: 'ollama' }), 'gpt-oss:120b');
  assert.equal(agentModel(c.connections, 'critic', { provider: 'pi' }), undefined);
});

test('a keyed provider\'s key reaches only its own agents, and a bad address stops only the agents it would serve', () => {
  const c = parseLLMConfig({ MAESTRO_LLM: 'openai', MAESTRO_MODEL_CUTTER: 'ollama/gpt-oss:120b', MAESTRO_MODEL_CRITIC: 'ollama-local/qwen3-vl:4b', OPENAI_API_KEY: 'sk-openai-1', OLLAMA_API_KEY: 'ok-ollama-1', ANTHROPIC_API_KEY: 'sk-ant-1' });
  const seen = (r: (typeof LLM_ROLES)[number]) => JSON.stringify(resolveRole(c, r));
  assert.ok(seen('storyEditor').includes('sk-openai-1') && !seen('storyEditor').includes('ok-ollama-1') && !seen('storyEditor').includes('sk-ant-1'));
  assert.ok(seen('cutter').includes('ok-ollama-1') && !seen('cutter').includes('sk-openai-1') && !seen('cutter').includes('sk-ant-1'));
  assert.ok(!seen('critic').includes('-1'));
  assert.throws(() => parseLLMConfig({ MAESTRO_MODEL_CRITIC: 'ollama-local/qwen3-vl:4b', OLLAMA_HOST: '10.0.0.5:11434' }), /must run on this computer/);
  assert.doesNotThrow(() => parseLLMConfig({ MAESTRO_MODEL_CRITIC: 'ollama/kimi-k3.1-pro', OLLAMA_HOST: '10.0.0.5:11434' }));
  assert.doesNotThrow(() => parseLLMConfig({ OLLAMA_HOST: '10.0.0.5:11434' }));
});
