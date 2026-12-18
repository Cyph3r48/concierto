import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assetFromFile, detectScenes, detectSilences, flagFillers, indexAssets, probe, transcribe } from '../src/archivist.ts';
import { shortClip, syntheticClip, tmp } from './helpers.ts';

test('silence and scene detection find the two gaps in the synthetic clip', { timeout: 120_000 }, async () => {
  const src = await syntheticClip(tmp());
  const meta = await probe(src);
  assert.deepEqual([meta.width, meta.height, meta.fps], [1280, 720, 25]);
  const sil = await detectSilences(src);
  assert.equal(sil.length, 2);
  const near = (a: number, b: number) => Math.abs(a - b) < 0.2;
  assert.ok(near(sil[0].start, 5) && near(sil[0].end, 6.5), JSON.stringify(sil[0]));
  assert.ok(near(sil[1].start, 12) && near(sil[1].end, 14), JSON.stringify(sil[1]));
  assert.ok(Array.isArray(await detectScenes(src)));
});

test('filler flagging covers single words and pairs', () => {
  const w = (text: string, i: number) => ({ text, start: i, end: i + 0.5 });
  const out = flagFillers(['So', 'um', 'you', 'know', 'it', 'works.'].map(w));
  assert.deepEqual(out.map((x) => x.filler), [false, true, true, true, false, false]);
});

// Needs uv plus a one-off model download; skipped when that is unreachable.
test('ASR returns word timestamps', { timeout: 120_000 }, async (t) => {
  const src = await syntheticClip(tmp());
  let words;
  try { words = await transcribe(src); } catch (e) { t.skip(`faster-whisper unavailable: ${String(e).split('\n')[0]}`); return; }
  assert.ok(Array.isArray(words));
});

test('the Archivist indexes every asset and puts words, silences and scene cuts on the reel', { timeout: 120_000 }, async () => {
  const dir = tmp();
  const x = await assetFromFile('x', await shortClip(dir, 'x.mp4', { seconds: 3, size: '640x360', silent: [1, 2] }));
  const y = await assetFromFile('y', await shortClip(dir, 'y.mp4', { seconds: 4, size: '320x180', audio: false }));
  const z = await assetFromFile('z', await shortClip(dir, 'z.mp4', { seconds: 2, size: '320x180', silent: [0.5, 1.5] }));
  assert.deepEqual([x.hasAudio, y.hasAudio, z.hasAudio], [true, false, true]);
  const word = (text: string) => ({ text, start: 0.5, end: 0.8, filler: false });
  const media = await indexAssets([x, y, z], { probe, detectSilences, detectScenes, transcribe: async (p) => [word(p.replace(/^.*\//, ''))] });
  assert.deepEqual(media.reel.map((r) => r.assetId), ['x', 'y', 'z']);
  const [rx, ry, rz] = media.reel;
  assert.ok(rx.offset === 0 && Math.abs(ry.offset - rx.duration) < 1e-9 && Math.abs(rz.offset - (ry.offset + ry.duration)) < 1e-9 && Math.abs(media.duration - 9) < 0.2);
  assert.deepEqual([media.width, media.height], [640, 360], 'the frame is the first asset\'s');
  assert.deepEqual(media.words.map((w) => [w.text, +w.start.toFixed(2)]), [['x.mp4', 0.5], ['z.mp4', +(rz.offset + 0.5).toFixed(2)]], 'no words from the asset with no audio');
  assert.equal(media.silences.length, 2);
  const near = (a: number, b: number) => Math.abs(a - b) < 0.2;
  assert.ok(near(media.silences[0].start, 1) && near(media.silences[0].end, 2), JSON.stringify(media.silences));
  assert.ok(near(media.silences[1].start, rz.offset + 0.5) && near(media.silences[1].end, rz.offset + 1.5), 'z\'s silence is shifted by its offset');
  await assert.rejects(indexAssets([], { probe, detectSilences, detectScenes, transcribe }), /no assets/);
});
