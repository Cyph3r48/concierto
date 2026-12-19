import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_MODELS, LLM_ENV_KEYS, LLM_ROLES, parseLLMConfig } from '../src/llm.ts';
import { workerEnv } from '../src/proc.ts';

test('the provider defaults to anthropic with today\'s models, and every provider has a default for every role', () => {
  const c = parseLLMConfig({});
  assert.equal(c.provider, 'anthropic');
  assert.deepEqual(LLM_ROLES.map((r) => DEFAULT_MODELS.anthropic[r]), ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-opus-5-5']);
  for (const p of Object.keys(DEFAULT_MODELS) as (keyof typeof DEFAULT_MODELS)[]) assert.deepEqual(Object.keys(DEFAULT_MODELS[p]).sort(), [...LLM_ROLES].sort());
});

test('an unknown provider is rejected by name, the flag beats the environment, and MAESTRO_MODEL overrides the defaults', () => {
  assert.throws(() => parseLLMConfig({ MAESTRO_LLM: 'gemini' }), /unknown LLM provider "gemini".*anthropic, openai, ollama, pi/);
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

