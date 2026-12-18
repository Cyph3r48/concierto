import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flagFillers, indexAssets, probe, detectSilences, detectScenes } from '../src/archivist.ts';
import { cuesToSource, spreadWords, wordsOfCues } from '../src/captions-in.ts';
import type { PlacedClip } from '../src/captions-in.ts';
import { importBundle } from '../src/import.ts';
import { mapCues } from '../src/timeline.ts';
import { realBundle, testPack, tmp } from './helpers.ts';
import { join } from 'node:path';

// Timeline 0-5.2: clip of asset x (asset 0.2-2.8 at 0), clip of asset y (asset 0.2-2.8 at 2.6). A gap is tested separately.
const clips: PlacedClip[] = [{ assetId: 'x', srcIn: 0.2, srcOut: 2.8, at: 0 }, { assetId: 'y', srcIn: 0.2, srcOut: 2.8, at: 2.6 }];
const r = (n: number) => +n.toFixed(4);

test('a cue inside one clip lands in that asset at the same offset', () => {
  const [q] = cuesToSource(clips, [{ start: 3, end: 4, text: 'six seven' }]);
  assert.deepEqual([q.assetId, r(q.srcStart), r(q.srcEnd), q.text], ['y', 0.6, 1.6, 'six seven']);
  const [x] = cuesToSource(clips, [{ start: 0.1, end: 1, text: 'one two three' }]);
  assert.deepEqual([x.assetId, r(x.srcStart), r(x.srcEnd)], ['x', 0.3, 1.2]);
});

test('a cue that crosses a clip border splits, and each piece keeps the words spoken in it', () => {
  // 2.0-3.2 over "aaaa bbbb cccc dddd": words end at 2.3, 2.6, 2.9, 3.2. Words 1-2 are in x, 3-4 in y.
  const out = cuesToSource(clips, [{ start: 2, end: 3.2, text: 'aaaa bbbb cccc dddd' }]);
  assert.deepEqual(out.map((q) => [q.assetId, q.text, r(q.srcStart), r(q.srcEnd)]), [['x', 'aaaa bbbb', 2.2, 2.8], ['y', 'cccc dddd', 0.2, 0.8]]);
});

test('a word where no clip plays is left out, and a cue wholly there leaves nothing', () => {
  const gap: PlacedClip[] = [{ assetId: 'x', srcIn: 0, srcOut: 1, at: 0 }, { assetId: 'x', srcIn: 5, srcOut: 6, at: 2 }];
  assert.deepEqual(cuesToSource(gap, [{ start: 1.2, end: 1.8, text: 'nowhere' }]), []);
  const out = cuesToSource(gap, [{ start: 0.5, end: 2.5, text: 'aaaa bbbb cccc dddd' }]);
  assert.deepEqual(out.map((q) => [q.text, r(q.srcStart), r(q.srcEnd)]), [['aaaa', 0.5, 1], ['dddd', 5, 5.5]], 'bbbb and cccc sit in the gap');
});

test('cues mapped to asset time map back to the same timeline time through the EDL (captions survive a re-cut)', () => {
  const edl = { version: 1, author: 'import' as const, reason: '', clips: clips.map((c, i) => ({ id: `c${i}`, assetId: c.assetId, srcIn: c.srcIn, srcOut: c.srcOut })) };
  const cues = [{ start: 0.1, end: 1, text: 'one two three' }, { start: 1, end: 2.4, text: 'four five' }, { start: 2.7, end: 3.8, text: 'six seven eight' }, { start: 3.8, end: 5.1, text: 'nine ten' }];
  const back = mapCues(edl, cuesToSource(clips, cues));
  assert.deepEqual(back.map((q) => [q.text, r(q.start), r(q.end)]), cues.map((c) => [c.text, c.start, c.end]));
});

test('words are spread by length, sorted, flagged for filler, and a stretch used twice is transcribed once', () => {
  assert.deepEqual(spreadWords('a bb', 0, 3).map((w) => [w.text, w.start, w.end]), [['a', 0, 1], ['bb', 1, 3]]);
  const q = (srcStart: number, srcEnd: number, text: string) => ({ assetId: 'x', srcStart, srcEnd, text, emphasis: [] });
  const words = wordsOfCues([q(2, 3, 'um yes'), q(0, 1, 'hello'), q(2, 3, 'um yes')], flagFillers).get('x')!;
  assert.deepEqual(words.map((w) => [w.text, w.filler]), [['hello', false], ['um', true], ['yes', false]]);
});

test('importing a bundle gives each asset the transcript of its cues, and the Archivist does not run ASR for it', { timeout: 120_000 }, async () => {
  const dir = tmp();
  const res = importBundle(await realBundle(dir, { music: false }), join(dir, 'project'), 'b', testPack);
  assert.ok(res.ok);
  const s = res.state;
  assert.deepEqual(s.assets[0].words!.map((w) => [w.text, r(w.start)]), [['one', 0.3], ['two', 0.5455], ['three', 0.7909], ['four', 1.2], ['five', 1.9]]);   // 0.9 s over lengths 3, 3, 5, then 1.4 s over 4, 4
  assert.deepEqual(s.assets[1].words!.map((w) => w.text), ['six', 'seven', 'eight', 'nine', 'ten']);
  const media = await indexAssets(s.assets, { probe, detectSilences, detectScenes, transcribe: async () => { throw new Error('ASR must not run for an asset that came with its words'); } });
  assert.equal(media.words.length, 10);
  assert.equal(r(media.words[5].start), r(media.reel[1].offset + 0.3), 'the second asset\'s words sit on the reel after the first');
});
