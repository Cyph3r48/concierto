import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { reconstruct, validateBundle } from '../../bundle/src/index.ts';
import { runEditJob } from '../src/edit.ts';
import { run } from '../src/proc.ts';
import { scriptedFor } from '../src/simulate.ts';
import { fileSink, readEvents, setEventSink } from '../src/state.ts';
import { streamProblems } from '../src/stream-check.ts';
import { mapCues, tlDuration } from '../src/timeline.ts';
import { SCENE_KINDS } from '../src/types.ts';
import type { StylePack } from '../src/types.ts';
import { realBundle, tmp } from './helpers.ts';

const ugc: StylePack = JSON.parse(readFileSync(new URL('../stylepacks/ugc-vertical.json', import.meta.url), 'utf8'));
const PLANTED = 'sk-ant-api03-planted-key-that-must-never-leave-the-process';
const us = (s: number) => Math.round(s * 1e6);

const files = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(d, e.name)) : [join(d, e.name)]));

async function lufsOf(path: string): Promise<number> {
  const { stderr } = await run('ffmpeg', ['-nostats', '-i', path, '-af', 'ebur128=peak=true', '-f', 'null', '-']);
  return Number(/Integrated loudness:\s*\n\s*I:\s+(-?[\d.]+) LUFS/.exec(stderr)?.[1]);
}

test('an edit job cuts a bundle with the scripted model and writes a result bundle the importer accepts', { timeout: 300_000 }, async () => {
  const dir = tmp();
  const bundleDir = await realBundle(dir);
  const job = join(dir, 'job');
  const keep = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = PLANTED;
  const prev = setEventSink(fileSink);
  let r;
  try { r = await runEditJob({ bundleDir, dir: job, brief: 'A short UGC ad', stylePack: ugc, llm: (s) => scriptedFor(s) }); } finally {
    setEventSink(prev);
    if (keep === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = keep;
  }
  const s = r.state;

  // The stream: starts with job.start, ends with job.done, every kind known.
  const events = readEvents(job);
  assert.equal(events[0].kind, 'job.start');
  assert.equal(events.at(-1)!.kind, 'job.done');
  assert.ok(events.every((e) => e.kind in SCENE_KINDS));
  assert.deepEqual(streamProblems(events), []);
  assert.ok(events.some((e) => e.kind === 'note' && /Result bundle written and validated/.test(e.msg)));
  assert.ok(events.findIndex((e) => e.kind === 'note' && /Result bundle written/.test(e.msg)) < events.length - 1, 'the result exists before job.done');

  // The result passes the importer on its own, and says it came from the editor.
  const checked = validateBundle(r.resultDir);
  assert.ok(checked.ok, checked.ok ? '' : JSON.stringify(checked.errors));
  assert.deepEqual([checked.bundle.producedBy, checked.bundle.revision, checked.bundle.projectId], ['editor', 2, 'fixture-campaign']);
  assert.deepEqual(checked.bundle.canvas, { width: 1080, height: 1920 });

  // Trims, caption timing and audio alignment agree with the editor's final EDL.
  const edl = s.edls.at(-1)!;
  assert.equal(edl.author, 'cutter');
  const edit = reconstruct(checked.bundle, checked.root);
  const video = edit.tracks.find((t) => t.id === 'video')!;
  const voice = edit.tracks.find((t) => t.id === 'voice')!;
  let at = 0;
  assert.deepEqual(video.items.map((i) => [i.assetId, i.srcIn, i.srcOut, i.at]), edl.clips.map((c) => {
    const row = [c.assetId, us(c.srcIn), us(c.srcOut), at]; at += us(c.srcOut) - us(c.srcIn); return row;
  }));
  assert.deepEqual(voice.items.map((i) => [i.assetId, i.srcIn, i.srcOut, i.at]), video.items.map((i) => [i.assetId, i.srcIn, i.srcOut, i.at]), 'the clips\' own audio is aligned with its picture');
  const cues = mapCues(edl, s.captions!);
  assert.deepEqual(edit.captions.cues.map((c) => [c.text, c.start, c.end]), cues.map((c) => [c.text, us(c.start), us(c.end)]));
  assert.ok(edit.captions.cues.length > 0);
  assert.ok(Math.abs(edit.duration / 1e6 - tlDuration(edl)) < 0.01 || edit.duration / 1e6 >= tlDuration(edl) - 0.01);

  // Music kept its gain; its fade-in stays on the first item and the closing fade-out lands on the new end.
  const music = edit.tracks.find((t) => t.id === 'music')!;
  assert.deepEqual([music.items[0].at, music.items[0].gainDb, music.items[0].fadeIn], [0, -8.5, 600_000]);
  assert.ok(music.items.at(-1)!.fadeOut > 0 && Math.abs(music.items.at(-1)!.end / 1e6 - tlDuration(edl)) < 0.01, 'music ends with the cut and fades out');

  // What the editor could not carry is still said. The Studio's own note travels on.
  assert.ok(checked.unsupported.some((u) => /ducked under the voice/.test(u)));
  assert.ok(checked.unsupported.some((u) => /emphasis colours/.test(u)));

  // The final render is what the bundle claims.
  const final = s.renders.findLast((x) => x.kind === 'final')!;
  const probe = JSON.parse((await run('ffprobe', ['-v', 'error', '-select_streams', 'v', '-show_entries', 'stream=width,height', '-of', 'json', final.path])).stdout).streams[0];
  assert.deepEqual([probe.width, probe.height], [1080, 1920]);
  const lufs = await lufsOf(final.path);
  assert.ok(Math.abs(lufs - -14) <= 1, `integrated loudness ${lufs} LUFS`);

  // The planted key reached no file the job wrote (state, events, ASS, renders, the result bundle).
  for (const f of [...files(job), ...files(r.resultDir)]) assert.ok(!readFileSync(f).includes(PLANTED), `${f} holds the planted key`);
  assert.ok(files(r.resultDir).every((f) => !/\.env|key/i.test(f)));

  // Running the same job again converges on the same result bundle instead of writing a second one.
  setEventSink(fileSink);
  try {
    const again = await runEditJob({ bundleDir, dir: job, brief: 'A short UGC ad', stylePack: ugc, llm: (st) => scriptedFor(st) });
    assert.equal(again.resultDir, r.resultDir);
    assert.deepEqual(readdirSync(join(job, 'result')), ['bundle-r2']);
    // A result that no longer passes the importer is refused, and the stream does not say done.
    writeFileSync(join(r.resultDir, 'manifest.json'), '{}');
    const before = readEvents(job).length;
    await assert.rejects(runEditJob({ bundleDir, dir: job, brief: 'x', stylePack: ugc, llm: (st) => scriptedFor(st) }), /result bundle was refused/);
    assert.notEqual(readEvents(job).slice(before).at(-1)!.kind, 'job.done');
  } finally { setEventSink(prev); }
});

test('a model answer that does not match the tool schema is refused before the agent sees it, and nothing is saved from it', { timeout: 120_000 }, async () => {
  const dir = tmp();
  const bundleDir = await realBundle(dir, { music: false });
  const job = join(dir, 'job');
  const prev = setEventSink(fileSink);
  try {
    await assert.rejects(runEditJob({ bundleDir, dir: job, brief: 'b', stylePack: ugc, llm: () => async () => ({ hook: 'only a hook, no beats' }) }), /malformed result: missing required key "beats"/);
    const saved = JSON.parse(readFileSync(join(job, 'state.json'), 'utf8'));
    assert.equal(saved.paperEdit, undefined);
    assert.ok(saved.media, 'the step before it was kept');
    assert.ok(!readEvents(job).some((e) => e.kind === 'job.done'));
    assert.ok(!existsSync(join(job, 'result')));
  } finally { setEventSink(prev); }
});

test('a bundle the importer refuses starts no job and writes nothing', { timeout: 60_000 }, async () => {
  const dir = tmp();
  const job = join(dir, 'job');
  mkdirSync(join(dir, 'empty'));
  await assert.rejects(runEditJob({ bundleDir: join(dir, 'empty'), dir: job, brief: 'b', stylePack: ugc, llm: () => async () => ({}) }), /the bundle was refused/);
  assert.ok(!existsSync(job));
});
