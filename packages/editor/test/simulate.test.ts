import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { SCENE_KINDS } from '../src/types.ts';
import type { SceneEvent } from '../src/types.ts';
import { syntheticSource } from '../src/simulate.ts';
import { tmp } from './helpers.ts';

const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const sim = (cwd: string, ...args: string[]) => promisify(execFile)(process.execPath, [cli, 'simulate', '--speed', '1000', ...args], { cwd });

test('simulate plays a whole job quickly and writes parseable SceneEvents of every kind', async () => {
  const cwd = tmp();
  const started = Date.now();
  await sim(cwd, '--name', 'demo');
  assert.ok(Date.now() - started < 10_000, 'finishes in under 10 s at speed 1000');

  const lines = readFileSync(join(cwd, 'project', 'demo', 'events.ndjson'), 'utf8').split('\n').filter(Boolean);
  const events: SceneEvent[] = lines.map((l) => JSON.parse(l));
  const counts = new Map<string, number>();
  for (const e of events) {
    assert.ok(e.kind in SCENE_KINDS, `unknown kind ${e.kind}`);
    assert.ok(typeof e.msg === 'string' && e.msg && !Number.isNaN(Date.parse(e.t)));
    counts.set(e.kind, (counts.get(e.kind) ?? 0) + 1);
  }
  // A job ends once: this one ended with job.done, so job.stopped (the other ending) is not in it.
  for (const kind of Object.keys(SCENE_KINDS).filter((k) => k !== 'job.stopped')) assert.ok((counts.get(kind) ?? 0) > 0, `no ${kind} events`);
  assert.equal(events.at(-1)!.kind, 'job.done');
});

test('simulate refuses to overwrite a project unless --fresh', async () => {
  const cwd = tmp();
  await sim(cwd, '--name', 'a');
  await assert.rejects(sim(cwd, '--name', 'a'), /already exists/);
  await sim(cwd, '--name', 'a', '--fresh');
  await assert.rejects(sim(cwd, '--name', '../a'), /invalid project name/);
});

test('the synthetic source is deterministic per seed and about five minutes long', () => {
  const a = syntheticSource(7).media;
  assert.deepEqual(a, syntheticSource(7).media);
  assert.notDeepEqual(a.words, syntheticSource(8).media.words);
  assert.ok(a.words.at(-1)!.end > 290 && a.words.at(-1)!.end <= a.duration);
  assert.ok(a.silences.some((s) => s.end - s.start > 1.5) && a.words.some((w) => w.filler));
});
