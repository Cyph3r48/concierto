import { test } from 'node:test';
import assert from 'node:assert/strict';
import { run, workerEnv } from '../src/proc.ts';

const SECRETS = { ANTHROPIC_API_KEY: 'sk-ant-planted-1234', OPENAI_API_KEY: 'sk-planted-5678', HTTPS_PROXY: 'http://proxy.invalid:3128', APIFY_TOKEN: 'apify_api_planted', VIDLAB_API_KEY: 'vl-planted' };

test('workers inherit tool paths and locale but no key, proxy or token, and stay offline', () => {
  const env = workerEnv({ PATH: '/usr/bin', LANG: 'C.UTF-8', ...SECRETS });
  assert.equal(env.PATH, '/usr/bin');
  assert.equal(env.LANG, 'C.UTF-8');
  for (const k of Object.keys(SECRETS)) assert.equal(k in env, false, `${k} reached a worker`);
  assert.deepEqual([env.HF_HUB_OFFLINE, env.TRANSFORMERS_OFFLINE, env.UV_OFFLINE], ['1', '1', '1']);
});

test('a child process started by run() sees none of the parent secrets', async () => {
  const saved = Object.fromEntries(Object.keys(SECRETS).map((k) => [k, process.env[k]]));
  Object.assign(process.env, SECRETS);
  try {
    const { stdout } = await run('env', []);
    for (const [k, v] of Object.entries(SECRETS)) assert.ok(!stdout.includes(k) && !stdout.includes(v), `${k} reached a child`);
    assert.match(stdout, /^UV_OFFLINE=1$/m);
  } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});
