import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { run, probeDuration } from '../src/proc.ts';
import { liveRender, progressParser } from '../src/render.ts';
import { assetFromFile } from '../src/archivist.ts';
import { importBundle } from '../src/import.ts';
import { barClip, baseState, middleRow, realBundle, shortClip, syntheticClip, syntheticMedia, testPack, tmp } from './helpers.ts';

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

async function meanVolume(path: string, from: number, to: number): Promise<number> {
  const { stderr } = await run('ffmpeg', ['-nostats', '-i', path, '-af', `atrim=start=${from}:end=${to},volumedetect`, '-vn', '-f', 'null', '-']);
  const m = /mean_volume: (-?[\d.]+|-inf) dB/.exec(stderr);
  return m ? Number(m[1]) : -Infinity;
}

test('a bundle project renders at the bundle canvas, and a music layer lands where it says with its fades', { timeout: 120_000 }, async () => {
  const dir = tmp();
  const r = importBundle(await realBundle(dir, { music: false }), join(dir, 'project'), 'b', testPack);
  assert.ok(r.ok);
  const s = r.state;
  s.media = { ...syntheticMedia(), reel: [{ assetId: 'c1', offset: 0, duration: 3 }, { assetId: 'c2', offset: 3, duration: 3 }], duration: 6 };
  // Silence the clips' own audio so only the layer is heard: a layer tone 440 Hz from 2.0 s to 4.0 s, 0.5 s fade in, 0.5 s fade out.
  s.assets.forEach((a) => { a.hasAudio = false; });
  const tone = join(dir, 'tone.wav');
  await run('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=3', '-c:a', 'pcm_s16le', tone]);
  s.layers = [{ id: 'music', assets: [{ id: 'm', path: tone, duration: 3, hasAudio: true }], items: [{ assetId: 'm', srcIn: 0, srcOut: 2, at: 2, gainDb: -6, fadeIn: 0.5, fadeOut: 0.5 }] }];
  const { buildArgs } = await import('../src/render.ts');
  assert.match(buildArgs(s, 'final', 'out.mp4', 'x.ass').join(' '), /volume=-6dB,afade=t=in:st=0:d=0.5,afade=t=out:st=1.5:d=0.5,adelay=2000\|2000/);

  const out = await liveRender.render(s, 'final');
  const probe = JSON.parse((await run('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,width,height,r_frame_rate:format=duration', '-of', 'json', out.path])).stdout);
  const v = probe.streams.find((x: { codec_type: string }) => x.codec_type === 'video');
  assert.deepEqual([v.width, v.height, v.r_frame_rate], [1080, 1920, '30/1']);
  assert.ok(Math.abs(Number(probe.format.duration) - 5.2) < 0.15);
  assert.ok((await meanVolume(out.path, 0, 1.8)) < -60, 'silent before the layer starts');
  assert.ok((await meanVolume(out.path, 2.8, 3.6)) > -30, 'the layer is heard in the middle');
  assert.ok((await meanVolume(out.path, 2.0, 2.15)) < (await meanVolume(out.path, 2.8, 3.6)) - 6, 'it fades in');
  assert.ok((await meanVolume(out.path, 4.2, 5.2)) < -60, 'silent after the layer ends');
});

test('the render is as long as the cut: the loudness pass does not leave audio hanging past the picture', { timeout: 120_000 }, async () => {
  const dir = tmp();
  const source = await shortClip(dir, 'x.mp4', { seconds: 3, size: '640x360' });
  const s = baseState(dir, source);
  s.assets = [await assetFromFile('a1', source)];
  s.media = { ...syntheticMedia(), reel: [{ assetId: 'a1', offset: 0, duration: 3 }], duration: 3 };
  s.edls = [{ version: 1, author: 'cutter', reason: 't', clips: [{ id: 'c1', assetId: 'a1', srcIn: 0, srcOut: 1.1 }, { id: 'c2', assetId: 'a1', srcIn: 1.5, srcOut: 2.1 }, { id: 'c3', assetId: 'a1', srcIn: 2.2, srcOut: 2.9 }] }];
  const r = await liveRender.render(s, 'final');
  const { stdout } = await run('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,duration', '-of', 'json', r.path]);
  for (const st of JSON.parse(stdout).streams) assert.ok(Math.abs(Number(st.duration) - 2.4) < 0.04, `${st.codec_type} lasts ${st.duration} s, the cut is 2.4 s`);
});

// A 1280x720 picture with a white bar at columns 200-280 (left of centre) in a pack that names a 1080x1920 frame.
async function verticalState(dir: string, focusX?: number, source = { size: '1280x720', bar: { x: 200, w: 80 } }) {
  const path = await barClip(dir, 'bar.mp4', source);
  const s = baseState(dir, path);
  s.assets = [await assetFromFile('a1', path)];
  s.stylePack = { ...testPack, frame: { width: 1080, height: 1920 } };
  s.media = { ...syntheticMedia(), reel: [{ assetId: 'a1', offset: 0, duration: 2 }], duration: 2, width: 1280, height: 720 };
  s.edls = [{ version: 1, author: 'cutter', reason: 't', clips: [{ id: 'c1', assetId: 'a1', srcIn: 0, srcOut: 1.5, ...(focusX === undefined ? {} : { focusX }) }] }];
  return s;
}
const white = (row: number[]) => row.map((v, x) => (v > 200 ? x : -1)).filter((x) => x >= 0);

test('a pack with a frame makes landscape footage a cropped 9:16 video: 1080x1920 final, 540x960 proxy, no black bars', { timeout: 120_000 }, async () => {
  const dir = tmp();
  const s = await verticalState(dir, 240 / 1280);
  const final = await liveRender.render(s, 'final');
  const proxy = await liveRender.render(s, 'proxy');
  const size = async (p: string) => (await run('ffprobe', ['-v', 'error', '-select_streams', 'v', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', p])).stdout.trim();
  assert.equal(await size(final.path), '1080,1920');
  assert.equal(await size(proxy.path), '540,960');
  // Letterboxing a 16:9 picture into 9:16 leaves black above and below; a crop fills every row with picture (flat grey 0x30 = 48).
  const row = await middleRow(proxy.path);
  assert.ok(row.slice(0, 4).every((v) => v > 30 && v < 70), `the picture reaches the frame's edge, got ${row.slice(0, 4)}`);
  const top = join(dir, 'top.gray');
  await run('ffmpeg', ['-y', '-v', 'error', '-ss', '0.5', '-i', proxy.path, '-frames:v', '1', '-vf', 'format=gray,crop=iw:8:0:0', '-f', 'rawvideo', top]);
  assert.ok(readFileSync(top).every((b) => b > 30), 'the top rows are picture, not black padding');
});

test('the crop follows the clip\'s focus: a bar left of centre is in frame at its focus and out of frame at the centre', { timeout: 120_000 }, async () => {
  const dir = tmp();
  const at = white(await middleRow((await liveRender.render(await verticalState(dir, 240 / 1280), 'proxy')).path));
  // The bar is 80 of 1280 columns; the window is 405 wide. Followed, the bar sits in the middle of the 540 columns.
  assert.ok(at.length > 30 && Math.abs((at[0] + at.at(-1)!) / 2 - 270) < 12, `bar spans ${at[0]}-${at.at(-1)}`);
  const centred = white(await middleRow((await liveRender.render(await verticalState(dir), 'proxy')).path));
  assert.equal(centred.length, 0, 'with no focus the crop is centred and misses the bar');
  const edge = white(await middleRow((await liveRender.render(await verticalState(dir, -3), 'proxy')).path));
  // Held at the left edge, the window is columns 0-404, so the bar lands at 200/405 of the width.
  assert.ok(edge.length > 30 && Math.abs(edge[0] - 266) < 8, `a focus past the left edge is held at the edge: bar at ${edge[0]}`);
});

test('a clip already in the pack\'s shape is not cropped, so Montage footage renders as it did', { timeout: 120_000 }, async () => {
  const dir = tmp();
  const s = await verticalState(dir, 0.9, { size: '1080x1920', bar: { x: 100, w: 90 } });
  const at = white(await middleRow((await liveRender.render(s, 'final')).path));
  assert.ok(at[0] >= 98 && at[0] <= 102 && at.at(-1)! >= 187 && at.at(-1)! <= 191, `bar stays at 100-190, got ${at[0]}-${at.at(-1)}`);
});

test('a pack without a frame still letterboxes landscape footage into the bundle canvas', { timeout: 120_000 }, async () => {
  const dir = tmp();
  const s = await verticalState(dir, 240 / 1280);
  s.stylePack = testPack;
  s.output = { width: 1080, height: 1920, frameRate: { num: 25, den: 1 } };
  const final = await liveRender.render(s, 'final');
  const { stdout } = await run('ffprobe', ['-v', 'error', '-select_streams', 'v', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', final.path]);
  assert.equal(stdout.trim(), '1080,1920');
  const top = join(dir, 'top.gray');
  await run('ffmpeg', ['-y', '-v', 'error', '-ss', '0.5', '-i', final.path, '-frames:v', '1', '-vf', 'format=gray,crop=iw:8:0:0', '-f', 'rawvideo', top]);
  assert.ok(readFileSync(top).every((b) => b < 24), 'the top rows are black padding');
});
