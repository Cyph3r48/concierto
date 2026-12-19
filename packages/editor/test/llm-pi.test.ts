import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveLLM, parseLLMConfig } from '../src/llm.ts';
import { GOOD, assistant, fakePi, req, withPath } from './fake-llm.ts';
import { tmp } from './helpers.ts';

test('pi: the schema goes in the prompt, the answer comes from the last assistant message, and the child is sandboxed', async () => {
  const p = fakePi();
  p.reply({ type: 'session', id: 'x' }, { type: 'agent_start' }, { type: 'message_end', message: { role: 'user', content: 'hi' } },
    assistant('draft, ignore'), assistant('```json\n' + JSON.stringify(GOOD) + '\n```'), { type: 'agent_settled', aborted: false });
  const out = await withPath(p.bin, () => liveLLM(parseLLMConfig({ MAESTRO_LLM: 'pi', MAESTRO_MODEL: 'openai-codex/gpt-6-sol' }))(req()));
  assert.deepEqual(out, GOOD);
  const argv = p.read('argv.txt').split('\0').slice(0, -1);
  assert.deepEqual(argv.slice(0, 3), ['-p', '--no-session', '--no-tools']);
  assert.equal(argv[argv.indexOf('--mode') + 1], 'json');
  assert.equal(argv[argv.indexOf('--model') + 1], 'openai-codex/gpt-6-sol');
  assert.match(argv[argv.indexOf('--system-prompt') + 1], /^You are the Cutter\.\n\nYou have no tools/);
  assert.ok(argv.indexOf('--') > argv.indexOf('--model'), 'options come before --');
  assert.match(p.read('stdin.txt'), /^Cut it\.\n\nJSON Schema for your answer:\n\{"type":"object"/);
  assert.match(p.read('cwd.txt'), /maestro-pi-/);
  assert.doesNotMatch(p.read('env.txt'), /OPENAI_API_KEY|sk-planted/);
  assert.match(p.read('env.txt'), /^PI_OFFLINE=1$/m);
});

test('pi: no model means no --model flag, and images go as @absolute-path arguments after --', async () => {
  const p = fakePi();
  p.reply(assistant(JSON.stringify(GOOD)));
  const dir = tmp();
  await withPath(p.bin, () => liveLLM(parseLLMConfig({ MAESTRO_LLM: 'pi' }))(req({ images: [{ path: join(dir, 'a b.jpg') }, { path: join(dir, 'c.jpg') }] })));
  const argv = p.read('argv.txt').split('\0').slice(0, -1);
  assert.equal(argv.includes('--model'), false);
  assert.deepEqual(argv.slice(argv.indexOf('--') + 1), [`@${join(dir, 'a b.jpg')}`, `@${join(dir, 'c.jpg')}`, 'Reply with only the JSON object.']);
});

test('pi: a failed model, bad shape, no answer, a non-zero exit and a timeout each fail with a clear message', async () => {
  const p = fakePi();
  const llm = (env: Record<string, string> = {}) => liveLLM(parseLLMConfig({ MAESTRO_LLM: 'pi', ...env }));
  await withPath(p.bin, async () => {
    p.reply(assistant('', { stopReason: 'error', errorMessage: '401 not logged in' }));
    await assert.rejects(llm()(req()), /Pi's model failed: 401 not logged in/);
    p.reply(assistant(JSON.stringify({ reason: 'only' })));
    await assert.rejects(llm()(req()), /malformed result: missing required key "clips"/);
    p.reply(assistant('no json here'));
    await assert.rejects(llm()(req()), /no JSON object/);
    p.reply({ type: 'agent_start' });
    await assert.rejects(llm()(req()), /Pi sent no assistant message/);
    writeFileSync(join(p.bin, 'exit'), '');
    await assert.rejects(llm()(req()), /pi exited with code 3: boom on stderr/);
  });
  const slow = fakePi();
  writeFileSync(join(slow.bin, 'sleep'), '');
  await withPath(slow.bin, async () => {
    const t0 = Date.now();
    await assert.rejects(liveLLM({ provider: 'pi', timeoutMs: 300 })(req()), /did not answer within 300 ms/);
    assert.ok(Date.now() - t0 < 3000);
  });
});

