import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { defaultsFor, liveLLM, parseLLMConfig } from '../src/llm.ts';
import { GOOD, OLLAMA_COM, OPENAI_COM, SCHEMA, fake, req, routeOriginsTo, textMsg, toolCall } from './fake-llm.ts';
import type { Fake } from './fake-llm.ts';
import { tmp } from './helpers.ts';

// api.openai.com is a fixed address: `routeOriginsTo` sends it to the fake, and `asked` shows what the code really called.
const openai = (apiKey = 'sk-test-planted-0001', env: Record<string, string> = {}) => parseLLMConfig({ MAESTRO_LLM: 'openai', ...(apiKey ? { OPENAI_API_KEY: apiKey } : {}), ...env });
const toOpenAI = (f: Fake) => routeOriginsTo({ [OPENAI_COM]: f });
const ollama = (f: Fake) => parseLLMConfig({ MAESTRO_LLM: 'ollama', OLLAMA_HOST: f.url });

test('ollama: a forced submit call is returned, with no key header, the role\'s model and images as data URLs', async () => {
  const f = await fake();
  try {
    const dir = tmp();
    writeFileSync(join(dir, 'f.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    f.reply = () => ({ json: toolCall(GOOD) });
    const out = await liveLLM(ollama(f))(req({ role: 'critic', images: [{ path: join(dir, 'f.jpg') }] }));
    assert.deepEqual(out, GOOD);
    const [s] = f.seen;
    assert.equal(s.url, '/v1/chat/completions');
    assert.equal(s.headers.authorization, undefined);
    assert.equal(s.body.model, defaultsFor('ollama', 'local-app').critic);
    assert.deepEqual(s.body.tool_choice, { type: 'function', function: { name: 'submit' } });
    assert.equal(s.body.tools[0].function.name, 'submit');
    assert.deepEqual(s.body.tools[0].function.parameters, SCHEMA);
    assert.equal(s.body.messages[0].role, 'system');
    const [img, txt] = s.body.messages[1].content;
    assert.equal(img.image_url.url, `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64')}`);
    assert.equal(txt.text, 'Cut it.');
    assert.equal(s.body.max_tokens, 8192);
  } finally { await f.close(); }
});

test('openai: the key goes to its own origin as a bearer token, MAESTRO_MODEL picks the model, no images means plain text', async () => {
  const f = await fake();
  const net = toOpenAI(f);
  try {
    f.reply = () => ({ json: toolCall(GOOD) });
    await liveLLM(openai('sk-test-planted-0001', { MAESTRO_MODEL: 'gpt-test' }))(req());
    assert.deepEqual(net.asked, ['https://api.openai.com/v1/chat/completions']);
    const [s] = f.seen;
    assert.equal(s.headers.authorization, 'Bearer sk-test-planted-0001');
    assert.equal(s.body.model, 'gpt-test');
    assert.equal(s.body.messages[1].content, 'Cut it.');
    assert.equal(s.body.max_completion_tokens, 8192);
  } finally { net.restore(); await f.close(); }
});

test('openai without a key fails before any request, naming the variable', async () => {
  const f = await fake();
  const net = toOpenAI(f);
  try {
    await assert.rejects(liveLLM(openai(''))(req()), /OPENAI_API_KEY is not set/);
    assert.equal(f.seen.length, 0);
  } finally { net.restore(); await f.close(); }
});

test('a model that ignores the forced call is accepted only when its JSON text passes checkShape', async () => {
  const f = await fake();
  try {
    const llm = liveLLM(ollama(f));
    f.reply = () => ({ json: textMsg('Here you go:\n```json\n' + JSON.stringify(GOOD) + '\n```') });
    assert.deepEqual(await llm(req()), GOOD);
    f.reply = () => ({ json: textMsg(`Sure. ${JSON.stringify(GOOD)} Hope that helps.`) });
    assert.deepEqual(await llm(req()), GOOD);
    f.reply = () => ({ json: textMsg(JSON.stringify({ reason: 'x' })) });
    await assert.rejects(llm(req()), /malformed result: missing required key "clips"/);
    f.reply = () => ({ json: textMsg('I cannot do that.') });
    await assert.rejects(llm(req()), /no JSON object/);
    f.reply = () => ({ json: { choices: [{ message: { content: null } }] } });
    await assert.rejects(llm(req()), /did not call the submit tool/);
  } finally { await f.close(); }
});

test('a forced call with a malformed answer is rejected, and a provider error carries its status but never the key', async () => {
  const f = await fake();
  const net = toOpenAI(f);
  try {
    f.reply = () => ({ json: toolCall({ reason: 5, clips: [] }) });
    await assert.rejects(liveLLM(openai())(req()), /malformed result\.reason: expected a string/);
    f.reply = () => ({ status: 401, json: { error: { message: 'bad key' } } });
    await assert.rejects(liveLLM(openai())(req()), (e: Error) => /HTTP 401/.test(e.message) && !e.message.includes('sk-test-planted'));
  } finally { net.restore(); await f.close(); }
});

test('a redirect to another origin is refused and the key never reaches it', async () => {
  const [a, b] = [await fake(), await fake()];
  const net = toOpenAI(a);
  try {
    b.reply = () => ({ json: toolCall(GOOD) });
    a.reply = () => ({ status: 307, headers: { location: `${b.url}/v1/chat/completions` } });
    await assert.rejects(liveLLM(openai())(req()), /redirect.*refused/);
    assert.equal(a.seen.length, 1);
    assert.equal(b.seen.length, 0);
  } finally { net.restore(); await a.close(); await b.close(); }
});

test('a request that outlives the timeout fails instead of hanging', async () => {
  const f = await fake();
  try {
    f.reply = () => { throw new Error('unused'); };
    // A server that never answers: take the request and hold the socket.
    const hang = createServer(() => {});
    await new Promise<void>((r) => hang.listen(0, '127.0.0.1', r));
    const cfg = parseLLMConfig({ MAESTRO_LLM: 'ollama', OLLAMA_HOST: `http://127.0.0.1:${(hang.address() as { port: number }).port}`, MAESTRO_LLM_TIMEOUT_MS: '1000' });
    await assert.rejects(liveLLM(cfg)(req()), /failed/);
    hang.closeAllConnections();
    await new Promise((r) => hang.close(r));
  } finally { await f.close(); }
});


test('a bad answer is asked again once, and the second good answer is returned', async () => {
  const f = await fake();
  try {
    let n = 0;
    f.reply = () => ({ json: n++ === 0 ? textMsg('Sure, here it is.') : toolCall(GOOD) });
    assert.deepEqual(await liveLLM(ollama(f))(req()), GOOD);
    assert.equal(f.seen.length, 2);
  } finally { await f.close(); }
});

test('ollama direct: the key goes to https://ollama.com only, as a bearer token, with the bare model name', async () => {
  const f = await fake();
  const net = routeOriginsTo({ [OLLAMA_COM]: f });
  try {
    f.reply = () => ({ json: toolCall(GOOD) });
    const config = parseLLMConfig({ MAESTRO_LLM: 'ollama', OLLAMA_API_KEY: 'ok-test-key-0001', MAESTRO_MODEL_CUTTER: 'gpt-oss:120b-cloud' });
    assert.deepEqual(await liveLLM(config)(req()), GOOD);
    assert.deepEqual(net.asked, ['https://ollama.com/v1/chat/completions']);
    assert.equal(f.seen[0].headers.authorization, 'Bearer ok-test-key-0001');
    assert.equal(f.seen[0].body.model, 'gpt-oss:120b');
  } finally { net.restore(); await f.close(); }
});

test('ollama direct without a key fails before any request; the local-app route and ollama-local never send the key', async () => {
  const f = await fake();
  const net = routeOriginsTo({ [OLLAMA_COM]: f });
  try {
    f.reply = () => ({ json: toolCall(GOOD) });
    await assert.rejects(liveLLM(parseLLMConfig({ MAESTRO_LLM: 'ollama' }))(req()), /OLLAMA_API_KEY is not set/);
    assert.equal(net.asked.length, 0);
    for (const env of [{ MAESTRO_LLM: 'ollama', OLLAMA_CLOUD_VIA: 'local' }, { MAESTRO_LLM: 'ollama-local' }]) {
      await liveLLM(parseLLMConfig({ ...env, OLLAMA_API_KEY: 'ok-test-key-0001', OLLAMA_HOST: f.url }))(req());
    }
    assert.equal(f.seen.length, 2);
    for (const s of f.seen) assert.equal(s.headers.authorization, undefined);
    assert.equal(net.asked.some((u) => u.startsWith('https://ollama.com')), false);
  } finally { net.restore(); await f.close(); }
});

test('ollama direct: a host the user typed never receives the key, whatever OLLAMA_HOST says', async () => {
  const [typed, cloud] = [await fake(), await fake()];
  const net = routeOriginsTo({ [OLLAMA_COM]: cloud });
  try {
    typed.reply = () => ({ json: toolCall(GOOD) });
    cloud.reply = () => ({ json: toolCall(GOOD) });
    await liveLLM(parseLLMConfig({ MAESTRO_LLM: 'ollama', OLLAMA_CLOUD_VIA: 'direct', OLLAMA_HOST: typed.url, OLLAMA_API_KEY: 'ok-test-key-0001' }))(req());
    assert.equal(typed.seen.length, 0);
    assert.equal(cloud.seen[0].headers.authorization, 'Bearer ok-test-key-0001');
    assert.deepEqual(net.asked, ['https://ollama.com/v1/chat/completions']);
  } finally { net.restore(); await typed.close(); await cloud.close(); }
});

test('ollama direct: a redirect from ollama.com is refused and the key stays', async () => {
  const [a, b] = [await fake(), await fake()];
  const net = routeOriginsTo({ [OLLAMA_COM]: a });
  try {
    b.reply = () => ({ json: toolCall(GOOD) });
    a.reply = () => ({ status: 307, headers: { location: `${b.url}/v1/chat/completions` } });
    await assert.rejects(liveLLM(parseLLMConfig({ MAESTRO_LLM: 'ollama', OLLAMA_API_KEY: 'ok-test-key-0001' }))(req()), /redirect.*refused/);
    assert.equal(b.seen.length, 0);
  } finally { net.restore(); await a.close(); await b.close(); }
});
