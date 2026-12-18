import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { run, probeDuration } from '../src/proc.ts';
import { liveRender, progressParser } from '../src/render.ts';
import { baseState, syntheticClip, syntheticMedia, tmp } from './helpers.ts';

test('proxy render of a 3-clip EDL with burned captions', { timeout: 120_000 }, async () => {
  const dir = tmp();
  const source = await syntheticClip(dir);
  const s = baseState(dir, source);
  s.media = syntheticMedia(source);
  s.edls = [{ version: 1, author: 'cutter', reason: 'test', clips: [
    { id: 'c1', srcIn: 1, srcOut: 4 }, { id: 'c2', srcIn: 8, srcOut: 11 }, { id: 'c3', srcIn: 15, srcOut: 19 },
  ] }];
  s.captions = [
    { srcStart: 1.2, srcEnd: 2.5, text: 'hello there world', emphasis: ['world'] },
    { srcStart: 8.2, srcEnd: 9.5, text: 'second cue', emphasis: [] },
    { srcStart: 5, srcEnd: 6, text: 'cut out', emphasis: [] },
  ];

  const progress: number[] = [];
  const r = await liveRender.render(s, 'proxy', (p) => progress.push(p));
  assert.equal(r.kind, 'proxy');
  assert.equal(progress.at(-1), 1);
  assert.ok(progress.length >= 2 && progress.every((p, i) => p >= 0 && p <= 1 && (i === 0 || p >= progress[i - 1])), `progress ${progress}`);
  assert.ok(existsSync(r.path));
  assert.ok(Math.abs((await probeDuration(r.path)) - 10) <= 0.2);
  const { stdout } = await run('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,width,height', '-of', 'json', r.path]);
  const streams = JSON.parse(stdout).streams;
  const video = streams.find((x: { codec_type: string }) => x.codec_type === 'video');
  assert.deepEqual([video.width, video.height], [960, 540]);
  assert.ok(streams.some((x: { codec_type: string }) => x.codec_type === 'audio'));

  const frames = await liveRender.sampleFrames(r, 5);
  assert.equal(frames.length, 5);
  for (const f of frames) assert.ok(existsSync(f.path) && f.t > 0 && f.t < 10);
  const jpg = await run('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', frames[0].path]);
  assert.match(jpg.stdout, /mjpeg/);

  const l = await liveRender.loudness(r);
  assert.ok(Number.isFinite(l.lufs) && Number.isFinite(l.truePeak));
});

test('progressParser reads out_time_us across split chunks and caps at 1', () => {
  const got: number[] = [];
  const feed = progressParser(10, (p) => got.push(p));
  feed('frame=1\nout_time_us=2500');
  feed('000\nspeed=1x\nout_time_us=99000000\nout_t');
  assert.deepEqual(got, [0.25, 1]);
});
