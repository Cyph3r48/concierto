import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_MODELS, isCloudModel, LLM_ENV_KEYS, LLM_ROLES, modelFor, parseLLMConfig, PROVIDER_TABLE, PROVIDERS } from '../src/llm.ts';
import { workerEnv } from '../src/proc.ts';

test('the provider defaults to anthropic with today\'s models, and every provider has a default for every role', () => {
  const c = parseLLMConfig({});
  assert.equal(c.provider, 'anthropic');
  assert.deepEqual(LLM_ROLES.map((r) => DEFAULT_MODELS.anthropic[r]), ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-opus-5-5']);
  for (const p of Object.keys(DEFAULT_MODELS) as (keyof typeof DEFAULT_MODELS)[]) assert.deepEqual(Object.keys(DEFAULT_MODELS[p]).sort(), [...LLM_ROLES].sort());
});

test('an unknown provider is rejected by name, the flag beats the environment, and MAESTRO_MODEL overrides the defaults', () => {
  assert.throws(() => parseLLMConfig({ MAESTRO_LLM: 'gemini' }), /unknown LLM provider "gemini".*anthropic, openai, chatgpt, ollama, ollama-local, pi/);
  assert.throws(() => parseLLMConfig({}, { provider: 'nope' }), /unknown LLM provider "nope"/);
  assert.equal(parseLLMConfig({ MAESTRO_LLM: 'openai' }, { provider: 'pi' }).provider, 'pi');
  assert.equal(parseLLMConfig({ MAESTRO_LLM: ' OpenAI ' }).provider, 'openai');
  assert.equal(parseLLMConfig({ MAESTRO_LLM: 'pi', MAESTRO_MODEL: 'openai-codex/gpt-6-sol' }).model, 'openai-codex/gpt-6-sol');
  assert.throws(() => parseLLMConfig({ MAESTRO_LLM_TIMEOUT_MS: 'soon' }), /MAESTRO_LLM_TIMEOUT_MS/);
});

test('OLLAMA_HOST takes a bare host:port or a URL, and the OpenAI base URL is fixed', () => {
  const base = (env: Record<string, string>) => (parseLLMConfig({ MAESTRO_LLM: 'ollama', ...env }) as { baseUrl: string }).baseUrl;
  assert.equal(base({}), 'http://127.0.0.1:11434/v1');
  assert.equal(base({ OLLAMA_HOST: '10.0.0.5:11434' }), 'http://10.0.0.5:11434/v1');
  assert.equal(base({ OLLAMA_HOST: 'https://ollama.example/' }), 'https://ollama.example/v1');
  assert.throws(() => base({ OLLAMA_HOST: 'ftp://x' }), /http or https/);
  assert.equal((parseLLMConfig({ MAESTRO_LLM: 'openai', OPENAI_API_KEY: 'k' }) as { baseUrl: string }).baseUrl, 'https://api.openai.com/v1');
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
  const c = parseLLMConfig({ MAESTRO_LLM: 'ollama-local' });
  assert.equal(c.provider, 'ollama-local');
  assert.equal((c as { baseUrl: string }).baseUrl, 'http://127.0.0.1:11434/v1');
  assert.equal(modelFor(c, 'critic'), 'qwen3-vl:4b');
  for (const ok of ['localhost:11434', '127.0.0.2:11434', 'http://[::1]:11434']) assert.doesNotThrow(() => parseLLMConfig({ MAESTRO_LLM: 'ollama-local', OLLAMA_HOST: ok }), ok);
  for (const bad of ['10.0.0.5:11434', 'https://ollama.example', '127.0.0.1.evil.example:11434']) assert.throws(() => parseLLMConfig({ MAESTRO_LLM: 'ollama-local', OLLAMA_HOST: bad }), /must run on this computer/, bad);
  assert.doesNotThrow(() => parseLLMConfig({ MAESTRO_LLM: 'ollama', OLLAMA_HOST: '10.0.0.5:11434' }));
});

test('a role\'s own model beats MAESTRO_MODEL, which beats the default', () => {
  const c = parseLLMConfig({ MAESTRO_LLM: 'openai', MAESTRO_MODEL: 'gpt-5-mini', MAESTRO_MODEL_CRITIC: 'gpt-5' });
  assert.deepEqual(LLM_ROLES.map((r) => modelFor(c, r)), ['gpt-5-mini', 'gpt-5-mini', 'gpt-5-mini', 'gpt-5']);
  assert.equal(modelFor(parseLLMConfig({ MAESTRO_LLM: 'openai', MAESTRO_MODEL_CUTTER: ' gpt-5-nano ' }), 'cutter'), 'gpt-5-nano');
  assert.equal(modelFor(parseLLMConfig({ MAESTRO_LLM: 'openai' }), 'cutter'), 'gpt-5-mini');
});
