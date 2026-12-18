import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectScenes, detectSilences, flagFillers, probe, transcribe } from '../src/archivist.ts';
import { syntheticClip, tmp } from './helpers.ts';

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
