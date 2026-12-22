import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseLLMConfig } from '../src/llm.ts';
import { PROBE_SECONDS, PROBE_SEED, probeAgents, probeConfig, probeProblem } from '../src/probe.ts';
import { scriptedLLM, syntheticSource } from '../src/simulate.ts';
import { setEventSink } from '../src/state.ts';
import type { LLM, LLMRole } from '../src/types.ts';
import { fake, toolCall } from './fake-llm.ts';
import { testPack } from './helpers.ts';

const ROLES: LLMRole[] = ['storyEditor', 'cutter', 'captioner', 'critic'];
const src = syntheticSource(PROBE_SEED, PROBE_SECONDS);
// A model that answers every agent validly.
const good = (): LLM => scriptedLLM({ read: () => src, seed: 1, escalate: false, keepAll: true, wait: async () => {} });
const byRole = (rs: { role: LLMRole; ok: boolean; detail: string }[]) => Object.fromEntries(rs.map((r) => [r.role, r]));

test('a model that answers every agent validly passes all four, and the probe writes and prints no events', async () => {
  const seen: unknown[] = [];
  const prev = setEventSink((_dir, e) => seen.push(e));
  try {
    const rs = await probeAgents(good(), testPack);
    assert.deepEqual(rs.map((r) => [r.role, r.ok]), ROLES.map((r) => [r, true]));
  } finally {
    setEventSink(prev);
  }
  assert.deepEqual(seen, []);
});

test('an agent whose model answers with the wrong shape fails with a reason; the others still pass', async () => {
  const ok = good();
  const llm: LLM = async (req) => ((req.schema as { title: string }).title === 'captions' ? { cues: 'some text' } : ok(req));
  const rs = byRole(await probeAgents(llm, testPack));
  assert.equal(rs.captioner.ok, false);
  assert.ok(rs.captioner.detail.length > 0 && rs.captioner.detail.length <= 300);
  assert.deepEqual(ROLES.filter((r) => r !== 'captioner').map((r) => rs[r].ok), [true, true, true]);
});

test('the real live path rejects a bad shape from a provider', async () => {
  const f = await fake();
  try {
    // The valid answers, recorded from the scripted model; the fake Ollama serves them by the schema the agent really sent,
    // except the Captioner's, which is caption text instead of word indices.
    const answers = new Map<LLMRole, unknown>();
    const ok = good();
    await probeAgents(async (req) => { const a = await ok(req); answers.set(req.role, a); return a; }, testPack);
    const roleOf: Record<string, LLMRole> = { paper_edit: 'storyEditor', edl: 'cutter', captions: 'captioner', critique: 'critic' };
    f.reply = (s) => {
      const role = roleOf[s.body.tools[0].function.parameters.title];
      return { json: toolCall(role === 'captioner' ? { cues: 'some text' } : answers.get(role)) };
    };
    const rs = byRole(await probeConfig(parseLLMConfig({ MAESTRO_LLM: 'ollama', OLLAMA_HOST: f.url }), testPack));
    assert.equal(rs.captioner.ok, false);
    assert.match(rs.captioner.detail, /cues/);
    for (const r of ['storyEditor', 'cutter', 'critic'] as const) assert.equal(rs[r].ok, true, rs[r].detail);
  } finally { await f.close(); }
});

test('probeConfig skips a role that passed and probes a failure again', async () => {
  const config = parseLLMConfig({ MAESTRO_LLM: 'ollama-local', MAESTRO_MODEL: 'probe-cache-test' });
  const ok = good();
  const calls: LLMRole[] = [];
  let breakCaptioner = true;
  const llm: LLM = async (req) => {
    calls.push(req.role);
    return req.role === 'captioner' && breakCaptioner ? { cues: 'x' } : ok(req);
  };
  const first = await probeConfig(config, testPack, llm);
  assert.deepEqual(first.map((r) => r.ok), [true, true, false, true]);
  assert.equal(first[0].model, 'probe-cache-test');
  assert.equal(first[0].provider, 'ollama-local');
  calls.length = 0;
  breakCaptioner = false;
  const second = await probeConfig(config, testPack, llm);
  assert.deepEqual(calls, ['captioner']);
  assert.deepEqual(second.map((r) => r.ok), [true, true, true, true]);
  assert.equal(second[0].detail, 'checked earlier');
  // A different model is a different key.
  calls.length = 0;
  await probeConfig(parseLLMConfig({ MAESTRO_LLM: 'ollama-local', MAESTRO_MODEL: 'probe-cache-other' }), testPack, llm);
  assert.equal(calls.length, 4);
});

test('a failed check never carries a key in its reason', async () => {
  const key = 'probe-redact-key-0123456789';
  const config = parseLLMConfig({ MAESTRO_LLM: 'ollama', OLLAMA_API_KEY: key, MAESTRO_MODEL: 'probe-redact-test' });
  const rs = await probeConfig(config, testPack, async () => { throw new Error(`401 for Bearer ${key}`); });
  assert.ok(rs.every((r) => !r.ok && !r.detail.includes(key) && r.detail.includes('[key]')));
});

test('with no model named (Pi picks one), a pass is not kept', async () => {
  const config = parseLLMConfig({ MAESTRO_LLM: 'pi' });
  const calls: LLMRole[] = [];
  const ok = good();
  const llm: LLM = async (req) => (calls.push(req.role), ok(req));
  await probeConfig(config, testPack, llm);
  calls.length = 0;
  await probeConfig(config, testPack, llm);
  assert.equal(calls.length, 4);
});

test('probeProblem names every failed agent with its provider, model and reason, and is null when all pass', () => {
  const r = (role: LLMRole, ok: boolean, detail: string) => ({ role, provider: 'ollama' as const, model: 'gpt-oss:120b', ok, ms: 1, detail });
  assert.equal(probeProblem([r('cutter', true, 'ok')]), null);
  const line = probeProblem([r('captioner', false, 'LLM returned a malformed result.cues[0]: expected an object.'), r('cutter', true, 'ok')])!;
  assert.equal(line, 'The Captioner (Ollama Cloud, gpt-oss:120b) failed the model check: LLM returned a malformed result.cues[0]: expected an object. Choose another model for that agent in Settings.');
});

test('probeProblem does not blame the model when the check could not reach it', () => {
  const r = (role: LLMRole, detail: string) => ({ role, provider: 'ollama' as const, model: 'gpt-oss:120b', ok: false, ms: 1, detail });
  const down = probeProblem([r('cutter', 'gpt-oss:120b: request to https://ollama.com failed: Unable to connect.')])!;
  assert.match(down, /^The model check could not reach the Cutter \(Ollama Cloud, gpt-oss:120b\): .*Unable to connect\. .*check the connection/);
  assert.doesNotMatch(down, /Choose another model/);
  const both = probeProblem([r('captioner', 'gpt-oss:120b did not call the submit tool'), r('critic', 'gpt-oss:120b: HTTP 503 from https://ollama.com: busy')])!;
  assert.match(both, /Captioner .*failed the model check.*could not reach the Critic.*Choose another model for that agent.*check the connection/);
  const shared = probeProblem([r('cutter', 'm did not call the submit tool'), r('critic', 'm did not call the submit tool')])!;
  assert.match(shared, /^The Cutter and the Critic \(Ollama Cloud, gpt-oss:120b\) failed the model check: m did not call the submit tool\. Choose another model for those agents in Settings\.$/);
});
