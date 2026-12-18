import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { run, probeDuration } from '../src/proc.ts';
import { liveRender, progressParser } from '../src/render.ts';
import { assetFromFile } from '../src/archivist.ts';
import { baseState, shortClip, syntheticClip, syntheticMedia, tmp } from './helpers.ts';

test('proxy render of a 3-clip EDL with burned captions', { timeout: 120_000 }, async () => {
  const dir = tmp();
  const source = await syntheticClip(dir);
  const s = baseState(dir, source);
  s.media = syntheticMedia();
  s.edls = [{ version: 1, author: 'cutter', reason: 'test', clips: [
    { id: 'c1', assetId: 'a1', srcIn: 1, srcOut: 4 }, { id: 'c2', assetId: 'a1', srcIn: 8, srcOut: 11 }, { id: 'c3', assetId: 'a1', srcIn: 15, srcOut: 19 },
  ] }];
  s.captions = [
    { assetId: 'a1', srcStart: 1.2, srcEnd: 2.5, text: 'hello there world', emphasis: ['world'] },
    { assetId: 'a1', srcStart: 8.2, srcEnd: 9.5, text: 'second cue', emphasis: [] },
    { assetId: 'a1', srcStart: 5, srcEnd: 6, text: 'cut out', emphasis: [] },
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

test('a cut over two assets of different size, one without audio, renders at the output frame', { timeout: 120_000 }, async () => {
  const dir = tmp();
  const x = await assetFromFile('x', await shortClip(dir, 'x.mp4', { seconds: 3, size: '1280x720' }));
  const y = await assetFromFile('y', await shortClip(dir, 'y.mp4', { seconds: 3, size: '640x640', audio: false }));
  const s = baseState(dir, x.path);
  s.assets = [x, y];
  s.media = { ...syntheticMedia(), reel: [{ assetId: 'x', offset: 0, duration: 3 }, { assetId: 'y', offset: 3, duration: 3 }], duration: 6 };
  s.edls = [{ version: 1, author: 'cutter', reason: 'test', clips: [
    { id: 'c1', assetId: 'x', srcIn: 0, srcOut: 1 }, { id: 'c2', assetId: 'y', srcIn: 0.5, srcOut: 1.5 }, { id: 'c3', assetId: 'x', srcIn: 2, srcOut: 3 },
  ] }];
  s.captions = [
    { assetId: 'y', srcStart: 0.6, srcEnd: 1.4, text: 'only in y', emphasis: [] },
    { assetId: 'y', srcStart: 2, srcEnd: 2.5, text: 'cut out of y', emphasis: [] },
  ];
  const r = await liveRender.render(s, 'proxy');
  assert.ok(Math.abs((await probeDuration(r.path)) - 3) <= 0.2);
  const { stdout } = await run('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,width,height', '-of', 'json', r.path]);
  const streams = JSON.parse(stdout).streams;
  const video = streams.find((q: { codec_type: string }) => q.codec_type === 'video');
  assert.deepEqual([video.width, video.height], [960, 540]);
  assert.ok(streams.some((q: { codec_type: string }) => q.codec_type === 'audio'));
  // The square clip is padded, not stretched: its middle second shows black bars at the left and right edges.
  const frame = join(dir, 'mid.png');
  await run('ffmpeg', ['-y', '-v', 'error', '-ss', '1.5', '-i', r.path, '-frames:v', '1', '-vf', 'crop=8:8:0:266,format=gray', '-f', 'rawvideo', frame]);
  assert.ok(readFileSync(frame).every((b) => b < 24), 'the left edge of the square clip is black padding');
});
