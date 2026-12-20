import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { checkLLM, defaultsFor, liveLLM, LLM_ROLES, parseLLMConfig } from '../src/llm.ts';
import type { LLMConfig } from '../src/llm.ts';
import { fake, fakePi, req, routeOllamaCloudTo, withPath } from './fake-llm.ts';
import { join } from 'node:path';
import { tmp } from './helpers.ts';

const ollama = (f: { url: string }) => parseLLMConfig({ MAESTRO_LLM: 'ollama', OLLAMA_HOST: f.url });

test('checkLLM: keys, a reachable and an unreachable Ollama, with the models it lacks', async () => {
  assert.equal((await checkLLM(parseLLMConfig({ OPENAI_API_KEY: 'k', MAESTRO_LLM: 'openai' }))).ok, true);
  assert.deepEqual(await checkLLM(parseLLMConfig({ MAESTRO_LLM: 'openai' })), { provider: 'openai', ok: false, detail: 'OPENAI_API_KEY is not set' });
  assert.equal((await checkLLM(parseLLMConfig({}))).ok, false);
  assert.equal((await checkLLM(parseLLMConfig({ ANTHROPIC_API_KEY: 'k' }))).ok, true);

  const f = await fake();
  try {
    f.reply = () => ({ json: { models: [{ name: 'gpt-oss:120b-cloud' }] } });
    const st = await checkLLM(ollama(f));
    assert.equal(st.ok, true);
    assert.equal(f.seen[0].url, '/api/tags');
    assert.deepEqual(st.missing, ['gpt-oss:20b-cloud', 'kimi-k3.1-pro:cloud']);
    f.reply = () => ({ json: { models: LLM_ROLES.map((r) => ({ name: defaultsFor('ollama', 'local-app')[r] })) } });
    assert.equal((await checkLLM(ollama(f))).missing, undefined);
  } finally { await f.close(); }
  const down = await checkLLM(parseLLMConfig({ MAESTRO_LLM: 'ollama', OLLAMA_HOST: '127.0.0.1:1' }));
  assert.equal(down.ok, false);
  assert.match(down.detail, /not reachable at http:\/\/127\.0\.0\.1:1/);
});

test('checkLLM ollama-local: a model that is not downloaded is not ready, and says which', async () => {
  const f = await fake();
  const local = parseLLMConfig({ MAESTRO_LLM: 'ollama-local', OLLAMA_HOST: f.url });
  try {
    f.reply = () => ({ json: { models: [{ name: 'gpt-oss:20b-cloud' }] } });
    const st = await checkLLM(local);
    assert.equal(st.ok, false);
    assert.deepEqual(st.missing, ['qwen3-vl:4b']);
    assert.match(st.detail, /not downloaded: qwen3-vl:4b/);
    f.reply = () => ({ json: { models: [{ name: 'qwen3-vl:4b' }] } });
    assert.equal((await checkLLM(local)).ok, true);
  } finally { await f.close(); }
});

test('pi missing from PATH is reported by name', async () => {
  const empty = tmp();
  const saved = process.env.PATH;
  process.env.PATH = empty;
  try {
    await assert.rejects(liveLLM({ provider: 'pi', timeoutMs: 2000 })(req()), /pi binary is not on PATH/);
    const st = await checkLLM({ provider: 'pi', timeoutMs: 2000 });
    assert.equal(st.ok, false);
    assert.match(st.detail, /not on PATH/);
  } finally { process.env.PATH = saved; }
});

test('checkLLM pi: installed, and ready or not for a named model', async () => {
  const p = fakePi();
  await withPath(p.bin, async () => {
    assert.equal((await checkLLM({ provider: 'pi', timeoutMs: 2000 })).ok, true);
    const ready = await checkLLM({ provider: 'pi', model: 'openai-codex/gpt-6-sol', timeoutMs: 2000 });
    assert.equal(ready.ok, true);
    assert.match(p.read('auth.txt'), /^auth check --model openai-codex\/gpt-6-sol --no-refresh$/m);
    writeFileSync(join(p.bin, 'auth-reply.txt'), 'not_ready\n');
    assert.equal((await checkLLM({ provider: 'pi', model: 'openai-codex/gpt-6-sol', timeoutMs: 2000 })).ok, false);
  });
});

test('checkLLM chatgpt: pi installed, signed in or not, and an expired token that a refresh fixes', async () => {
  const p = fakePi();
  const chatgpt = { provider: 'chatgpt', timeoutMs: 2000 } as const;
  await withPath(p.bin, async () => {
    const ok = await checkLLM(chatgpt);
    assert.equal(ok.ok, true);
    assert.match(ok.detail, /signed in to ChatGPT/);
    assert.equal(p.read('auth.txt'), 'auth check --provider openai-codex --no-refresh\n');   // no refresh needed, so none asked for
    writeFileSync(join(p.bin, 'auth-reply-refresh.txt'), 'ready\n');
    writeFileSync(join(p.bin, 'auth-reply.txt'), 'not_ready\n');   // access token expired, refresh works
    assert.equal((await checkLLM(chatgpt)).ok, true);
    writeFileSync(join(p.bin, 'auth-reply-refresh.txt'), 'invalid\n');
    const out = await checkLLM(chatgpt);
    assert.equal(out.ok, false);
    assert.match(out.detail, /not signed in to ChatGPT in Pi.*pi auth login openai-codex.*\/login/);
    assert.doesNotMatch(out.detail, /sk-|token/i);
  });
  const empty = tmp();
  const saved = process.env.PATH;
  process.env.PATH = empty;
  try { assert.match((await checkLLM(chatgpt)).detail, /pi binary is not on PATH/); } finally { process.env.PATH = saved; }
});

test('checkLLM ollama direct: needs a key, lists ollama.com without sending it, and says which models are missing', async () => {
  const f = await fake();
  const net = routeOllamaCloudTo(f);
  try {
    f.reply = () => ({ json: { models: [{ name: 'gpt-oss:120b' }] } });
    const none = await checkLLM(parseLLMConfig({ MAESTRO_LLM: 'ollama' }));
    assert.equal(none.ok, false);
    assert.match(none.detail, /OLLAMA_API_KEY is not set/);
    assert.equal(f.seen.length, 0);
    const st = await checkLLM(parseLLMConfig({ MAESTRO_LLM: 'ollama', OLLAMA_API_KEY: 'ok-test-key-0001' }));
    assert.equal(st.ok, true);
    assert.deepEqual(st.missing, ['gpt-oss:20b', 'kimi-k3.1-pro']);
    assert.deepEqual(net.asked, ['https://ollama.com/api/tags']);
    assert.equal(f.seen[0].headers.authorization, undefined);
    assert.equal(JSON.stringify(st).includes('ok-test-key-0001'), false);
    f.reply = () => ({ json: { models: LLM_ROLES.map((r) => ({ name: defaultsFor('ollama', 'direct')[r] })) } });
    assert.equal((await checkLLM(parseLLMConfig({ MAESTRO_LLM: 'ollama', OLLAMA_API_KEY: 'ok-test-key-0001' }))).missing, undefined);
    f.reply = () => ({ status: 503 });
    const down = await checkLLM(parseLLMConfig({ MAESTRO_LLM: 'ollama', OLLAMA_API_KEY: 'ok-test-key-0001' }));
    assert.equal(down.ok, false);
    assert.match(down.detail, /ollama\.com is not reachable/);
  } finally { net.restore(); await f.close(); }
});
