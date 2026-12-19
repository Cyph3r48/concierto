import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { DEFAULT_MODELS, liveLLM, parseLLMConfig } from '../src/llm.ts';
import type { LLMConfig } from '../src/llm.ts';
import { GOOD, SCHEMA, fake, req, textMsg, toolCall } from './fake-llm.ts';
import type { Fake } from './fake-llm.ts';
import { tmp } from './helpers.ts';

const openai = (f: Fake, apiKey = 'sk-test-planted-0001'): LLMConfig => ({ provider: 'openai', apiKey: apiKey || undefined, baseUrl: `${f.url}/v1`, timeoutMs: 5000 });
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
    assert.equal(s.body.model, DEFAULT_MODELS.ollama.critic);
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
  try {
    f.reply = () => ({ json: toolCall(GOOD) });
    await liveLLM({ ...openai(f), model: 'gpt-test' })(req());
    const [s] = f.seen;
    assert.equal(s.headers.authorization, 'Bearer sk-test-planted-0001');
    assert.equal(s.body.model, 'gpt-test');
    assert.equal(s.body.messages[1].content, 'Cut it.');
    assert.equal(s.body.max_completion_tokens, 8192);
  } finally { await f.close(); }
});

test('openai without a key fails before any request, naming the variable', async () => {
  const f = await fake();
  try {
    await assert.rejects(liveLLM(openai(f, ''))(req()), /OPENAI_API_KEY is not set/);
    assert.equal(f.seen.length, 0);
  } finally { await f.close(); }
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
  try {
    f.reply = () => ({ json: toolCall({ reason: 5, clips: [] }) });
    await assert.rejects(liveLLM(openai(f))(req()), /malformed result\.reason: expected a string/);
    f.reply = () => ({ status: 401, json: { error: { message: 'bad key' } } });
    await assert.rejects(liveLLM(openai(f))(req()), (e: Error) => /HTTP 401/.test(e.message) && !e.message.includes('sk-test-planted'));
  } finally { await f.close(); }
});

test('a redirect to another origin is refused and the key never reaches it', async () => {
  const [a, b] = [await fake(), await fake()];
  try {
    b.reply = () => ({ json: toolCall(GOOD) });
    a.reply = () => ({ status: 307, headers: { location: `${b.url}/v1/chat/completions` } });
    await assert.rejects(liveLLM(openai(a))(req()), /redirect.*refused/);
    assert.equal(a.seen.length, 1);
    assert.equal(b.seen.length, 0);
  } finally { await a.close(); await b.close(); }
});

test('a request that outlives the timeout fails instead of hanging', async () => {
  const f = await fake();
  try {
    f.reply = () => { throw new Error('unused'); };
    // A server that never answers: take the request and hold the socket.
    const hang = createServer(() => {});
    await new Promise<void>((r) => hang.listen(0, '127.0.0.1', r));
    const cfg = { ...ollama(f), baseUrl: `http://127.0.0.1:${(hang.address() as { port: number }).port}/v1`, timeoutMs: 1000 } as LLMConfig;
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
