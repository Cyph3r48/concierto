import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { speechProblem } from '../src/speech.ts';
import { fetchSpeech } from '../setup/speech-fetch.ts';
import { run } from '../src/proc.ts';
import { tmp } from './helpers.ts';

const hasUv = await run('uv', ['--version']).then(() => true, () => false);
const here = process.env;

// A `uv` that records its arguments and the offline flags it was given, and prints a download's progress.
function fakeUv(exit = 0) {
  const dir = tmp();
  const log = join(dir, 'uv.log');
  mkdirSync(join(dir, 'bin'));
  writeFileSync(join(dir, 'bin', 'uv'), `#!/bin/sh\necho "$@ OFFLINE=$UV_OFFLINE,$HF_HUB_OFFLINE,$TRANSFORMERS_OFFLINE" >> ${log}\nprintf 'model.bin:  40%%\\rmodel.bin: 100%%\\n' >&2\nexit ${exit}\n`);
  chmodSync(join(dir, 'bin', 'uv'), 0o755);
  return { env: { PATH: `${join(dir, 'bin')}${delimiter}${here.PATH}`, HOME: dir }, log };
}

test('with an empty uv and Hugging Face cache, speech recognition is reported as not downloaded, offline', { skip: !hasUv }, async () => {
  const d = tmp();
  const problem = await speechProblem({ ...here, UV_CACHE_DIR: join(d, 'uv'), HF_HOME: join(d, 'hf') });
  assert.match(problem!, /not downloaded yet.*faster-whisper.*"small" model/);
  assert.match(problem!, /Settings.*bun run setup:speech/);
});

test('the Whisper model that ATELIER_WHISPER_MODEL names is the one reported', { skip: !hasUv }, async () => {
  const d = tmp();
  const problem = await speechProblem({ ...here, UV_CACHE_DIR: join(d, 'uv'), HF_HOME: join(d, 'hf'), ATELIER_WHISPER_MODEL: 'large-v3' });
  assert.match(problem!, /"large-v3" model/);
});

test('without uv the message says so', async () => {
  assert.match((await speechProblem({ PATH: tmp() }))!, /needs uv/);
});

test('ready on a machine where the model was downloaded', { skip: !hasUv || (await speechProblem(here)) !== null ? 'speech recognition is not downloaded on this machine' : false }, async () => {
  assert.equal(await speechProblem(here), null);
});

test('the check runs offline and the download runs online, with the same environment otherwise', async () => {
  const { env, log } = fakeUv();
  assert.equal(await speechProblem(env), null);
  const heard: string[] = [];
  await fetchSpeech(env, (l) => heard.push(l));
  const lines = (await Bun.file(log).text()).trim().split('\n');
  assert.match(lines[0], /^run --with faster-whisper --with av<16 python .*speech\.py check OFFLINE=1,1,1$/);
  assert.match(lines[1], /speech\.py fetch OFFLINE=,,$/);
  assert.deepEqual(heard, ['model.bin:  40%', 'model.bin: 100%'], 'progress lines are passed on one by one');
});

test('a failed download rejects with the last thing it said', async () => {
  const { env } = fakeUv(3);
  await assert.rejects(fetchSpeech(env), /model\.bin: 100%/);
});
