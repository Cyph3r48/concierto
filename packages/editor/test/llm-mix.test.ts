// One edit, four companies: each agent runs on its own provider, through that provider's own route and key.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkAll, liveLLM, LLM_ROLES, parseLLMConfig } from '../src/llm.ts';
import { GOOD, OLLAMA_COM, OPENAI_COM, assistant, fake, fakePi, req, routeOriginsTo, toolCall, withPath } from './fake-llm.ts';

const KEYS = { OPENAI_API_KEY: 'sk-openai-mix-0001', OLLAMA_API_KEY: 'ok-ollama-mix-0001' };

// Story Editor on the ChatGPT plan (fake pi), Cutter on Ollama Cloud direct (fake ollama.com), Captioner on a local model
// (fake Ollama app on loopback), Critic on OpenAI (fake api.openai.com).
async function world() {
  const [cloud, local, openai] = [await fake(), await fake(), await fake()];
  const pi = fakePi();
  pi.reply(assistant(JSON.stringify(GOOD)));
  const net = routeOriginsTo({ [OLLAMA_COM]: cloud, [OPENAI_COM]: openai });
  const env = {
    MAESTRO_LLM: 'chatgpt',
    MAESTRO_MODEL_CUTTER: 'ollama/gpt-oss:120b',
    MAESTRO_MODEL_CAPTIONER: 'ollama-local/qwen3-vl:4b',
    MAESTRO_MODEL_CRITIC: 'openai/gpt-5',
    OLLAMA_CLOUD_VIA: 'direct', OLLAMA_HOST: local.url, ...KEYS,
  };
  const done = async () => { net.restore(); for (const f of [cloud, local, openai]) await f.close(); };
  return { cloud, local, openai, pi, net, env, done };
}

test('a mixed edit sends each agent to its own provider with that provider\'s model and key, and no key crosses over', async () => {
  const w = await world();
  try {
    for (const f of [w.cloud, w.local, w.openai]) f.reply = () => ({ json: toolCall(GOOD) });
    const llm = liveLLM(parseLLMConfig(w.env));
    await withPath(w.pi.bin, async () => {
      for (const role of LLM_ROLES) assert.deepEqual(await llm(req({ role })), GOOD);
    });
    // Story Editor: Pi, the ChatGPT login's model
    const argv = w.pi.read('argv.txt').split('\0');
    assert.equal(argv[argv.indexOf('--model') + 1], 'openai-codex/gpt-6.2-sol');
    // Cutter: ollama.com, bare model, the Ollama key
    assert.equal(w.cloud.seen.length, 1);
    assert.deepEqual([w.cloud.seen[0].body.model, w.cloud.seen[0].headers.authorization], ['gpt-oss:120b', `Bearer ${KEYS.OLLAMA_API_KEY}`]);
    // Captioner: the app on this computer, no key
    assert.equal(w.local.seen.length, 1);
    assert.deepEqual([w.local.seen[0].body.model, w.local.seen[0].headers.authorization], ['qwen3-vl:4b', undefined]);
    // Critic: api.openai.com, the OpenAI key
    assert.equal(w.openai.seen.length, 1);
    assert.deepEqual([w.openai.seen[0].body.model, w.openai.seen[0].headers.authorization], ['gpt-5', `Bearer ${KEYS.OPENAI_API_KEY}`]);
    assert.deepEqual(w.net.asked.filter((u) => u.startsWith('https:')), ['https://ollama.com/v1/chat/completions', 'https://api.openai.com/v1/chat/completions']);
    assert.doesNotMatch(w.pi.read('env.txt') + w.pi.read('argv.txt'), /mix-0001/);
  } finally { await w.done(); }
});

test('an agent whose provider has no key fails with that provider\'s message while the others still run', async () => {
  const w = await world();
  try {
    for (const f of [w.cloud, w.local, w.openai]) f.reply = () => ({ json: toolCall(GOOD) });
    const llm = liveLLM(parseLLMConfig({ ...w.env, OPENAI_API_KEY: '' }));
    await assert.rejects(llm(req({ role: 'critic' })), /OPENAI_API_KEY is not set/);
    assert.deepEqual(await llm(req({ role: 'captioner' })), GOOD);
    assert.equal(w.openai.seen.length, 0);
  } finally { await w.done(); }
});

test('checkAll reads every provider once, and each agent by its own provider', async () => {
  const w = await world();
  try {
    w.cloud.reply = () => ({ json: { models: [{ name: 'gpt-oss:120b' }] } });
    w.local.reply = () => ({ json: { models: [{ name: 'qwen3-vl:4b' }] } });
    await withPath(w.pi.bin, async () => {
      const all = await checkAll(parseLLMConfig(w.env));
      assert.deepEqual(Object.keys(all.byProvider).sort(), ['chatgpt', 'ollama', 'ollama-local', 'openai']);
      assert.deepEqual(LLM_ROLES.map((r) => [r, all.roles[r].provider, all.roles[r].model, all.roles[r].ok]), [
        ['storyEditor', 'chatgpt', 'gpt-6.2-sol', true], ['cutter', 'ollama', 'gpt-oss:120b', true], ['captioner', 'ollama-local', 'qwen3-vl:4b', true], ['critic', 'openai', 'gpt-5', true],
      ]);

      // No OpenAI key: the Critic is not ready, the others are.
      const noKey = await checkAll(parseLLMConfig({ ...w.env, OPENAI_API_KEY: '' }));
      assert.deepEqual(LLM_ROLES.map((r) => noKey.roles[r].ok), [true, true, true, false]);
      assert.equal(noKey.byProvider.openai?.detail, 'OPENAI_API_KEY is not set');

      // A local model that is not downloaded fails only the agent that runs it. Another local agent's model is fine.
      w.local.reply = () => ({ json: { models: [{ name: 'llama3.2:1b' }] } });
      const gone = await checkAll(parseLLMConfig({ ...w.env, MAESTRO_MODEL_STORY_EDITOR: 'ollama-local/llama3.2:1b' }));
      assert.equal(gone.byProvider['ollama-local']?.ok, false);
      assert.deepEqual(gone.byProvider['ollama-local']?.missing, ['qwen3-vl:4b']);
      assert.deepEqual(LLM_ROLES.map((r) => gone.roles[r].ok), [true, true, false, true]);
      assert.equal(gone.roles.storyEditor.provider, 'ollama-local');

      // An unreachable Ollama takes down every agent that uses it, and says so.
      const down = await checkAll(parseLLMConfig({ ...w.env, OLLAMA_HOST: '127.0.0.1:1' }));
      assert.equal(down.roles.captioner.ok, false);
      assert.match(down.roles.captioner.detail, /not reachable/);
    });
  } finally { await w.done(); }
});
