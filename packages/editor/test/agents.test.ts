import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildCues, wordsInCut } from '../src/captioner.ts';
import { cutter, tighten, validate } from '../src/cutter.ts';
import { checkShape } from '../src/schema.ts';
import { buildReel, fromReel, reelClips, splitRange, toReel } from '../src/reel.ts';
import { postProcess } from '../src/storyEditor.ts';
import { syntheticMedia, baseState, tmp } from './helpers.ts';

test('cutter splits clips at pauses longer than maxPause and drops sliver clips', () => {
  const r = tighten([{ srcIn: 0, srcOut: 20 }], [{ start: 5, end: 6.5 }, { start: 8, end: 8.5 }, { start: 12, end: 14 }], 0.6, 20);
  assert.equal(r.clips.length, 3);          // the 0.5 s pause stays
  assert.ok(r.clips[0].srcOut > 5 && r.clips[1].srcIn < 6.5);
  assert.throws(() => validate([{ id: 'x', assetId: 'v', srcIn: 3, srcOut: 3 }], { v: 20 }));
  assert.throws(() => validate([{ id: 'x', assetId: 'v', srcIn: 3, srcOut: 21 }], { v: 20 }));
  assert.throws(() => validate([{ id: 'x', assetId: 'w', srcIn: 3, srcOut: 4 }], { v: 20 }), /unknown asset "w"/);
});

test('story editor snaps beat edges to word boundaries and clamps to the duration', () => {
  const words = [{ text: 'a', start: 1, end: 1.4, filler: false }, { text: 'b', start: 2, end: 2.5, filler: false }];
  const pe = postProcess({ hook: 'h', beats: [{ label: 'x', srcIn: 1.2, srcOut: 2.4, why: '' }, { label: 'y', srcIn: 50, srcOut: 60, why: '' }] }, words, 3);
  assert.deepEqual(pe.beats.map((b) => [b.srcIn, b.srcOut]), [[1, 2.5]]);   // second beat clamps to nothing and is dropped
});

test('captions respect maxWords, never span a cut, and cover words the model skipped', () => {
  const edl = { version: 1, author: 'cutter' as const, reason: '', clips: [{ id: 'a', assetId: 'v', srcIn: 0, srcOut: 3 }, { id: 'b', assetId: 'v', srcIn: 10, srcOut: 12 }] };
  const words = [0, 1, 2, 10, 11, 5].map((t, i) => ({ text: `w${i}`, start: t, end: t + 0.5, filler: false }));
  const cut = wordsInCut(edl, buildReel([{ assetId: 'v', duration: 30 }]), words);
  assert.equal(cut.length, 5);   // the word at 5 s is outside the cut
  const cues = buildCues(cut, [{ from: 0, to: 4, emphasis: [1] }], 2);
  assert.deepEqual(cues.map((c) => c.text), ['w0 w1', 'w2', 'w3 w4']);
  assert.deepEqual(cues[0].emphasis, ['w1']);
  assert.deepEqual(buildCues(cut, [], 4).map((c) => c.text), ['w0 w1 w2', 'w3 w4']);
});

test('LLM boundary check names the bad key', () => {
  const schema = { type: 'object', required: ['a'], properties: { a: { type: 'number' } } };
  checkShape(schema, { a: 1 });
  assert.throws(() => checkShape(schema, {}), /missing required key "a"/);
  assert.throws(() => checkShape(schema, { a: 'x' }), /result\.a.*number/);
});

// Two assets of 10 s: x is reel 0-10, y is reel 10-20.
const reel = buildReel([{ assetId: 'x', duration: 10 }, { assetId: 'y', duration: 10 }]);

test('the reel converts between reel time and asset time, and cuts a range at asset borders', () => {
  assert.equal(toReel(reel, 'y', 2), 12);
  assert.deepEqual(fromReel(reel, 12), { assetId: 'y', t: 2 });
  assert.deepEqual(fromReel(reel, 10), { assetId: 'y', t: 0 }, 'a border belongs to the asset that starts there');
  assert.deepEqual(fromReel(reel, 20), { assetId: 'y', t: 10 }, 'the end of the reel belongs to the last asset');
  assert.equal(fromReel(reel, 20.5), undefined);
  assert.deepEqual(splitRange(reel, 8, 13), [{ assetId: 'x', srcIn: 8, srcOut: 10 }, { assetId: 'y', srcIn: 0, srcOut: 3 }]);
  assert.deepEqual(splitRange(reel, 3, 4), [{ assetId: 'x', srcIn: 3, srcOut: 4 }]);
  assert.deepEqual(splitRange(reel, 10, 10), []);
  assert.deepEqual(reelClips(reel, [{ id: 'c1', assetId: 'y', srcIn: 1, srcOut: 2 }]), [{ id: 'c1', srcIn: 11, srcOut: 12 }]);
  assert.throws(() => toReel(reel, 'z', 1), /not on the reel/);
});

test('captions across two assets keep each cue in the asset it was spoken in', () => {
  const edl = { version: 1, author: 'cutter' as const, reason: '', clips: [{ id: 'a', assetId: 'x', srcIn: 1, srcOut: 3 }, { id: 'b', assetId: 'y', srcIn: 1, srcOut: 3 }] };
  // Words in reel time: two in x (1.2, 2.2), two in y (reel 11.2, 12.2 = y 1.2, 2.2), one in y outside the cut.
  const words = [1.2, 2.2, 11.2, 12.2, 15].map((t, i) => ({ text: `w${i}`, start: t, end: t + 0.4, filler: false }));
  const cut = wordsInCut(edl, reel, words);
  assert.deepEqual(cut.map((w) => [w.assetId, +w.start.toFixed(2)]), [['x', 1.2], ['x', 2.2], ['y', 1.2], ['y', 2.2]]);
  const cues = buildCues(cut, [{ from: 0, to: 3, emphasis: [] }], 4);
  assert.deepEqual(cues.map((c) => [c.assetId, c.text, +c.srcStart.toFixed(2), +c.srcEnd.toFixed(2)]), [['x', 'w0 w1', 1.2, 2.6], ['y', 'w2 w3', 1.2, 2.6]], 'a cue never crosses from one asset to the next');
});

test('the cutter turns a reel-time clip that crosses two assets into one clip per asset', async () => {
  const s = baseState(tmp(), '/fake/x.mp4');
  s.assets = [{ id: 'x', path: '/fake/x.mp4', duration: 10, hasAudio: true }, { id: 'y', path: '/fake/y.mp4', duration: 10, hasAudio: true }];
  s.media = { ...syntheticMedia(), reel, duration: 20, words: [], silences: [], sceneCuts: [] };
  s.paperEdit = { hook: 'h', beats: [] };
  const { edls } = await cutter.run(s, async () => ({ reason: 'r', clips: [{ srcIn: 8, srcOut: 13 }, { srcIn: 15, srcOut: 18 }] }), []);
  assert.deepEqual(edls![0].clips.map((c) => [c.id, c.assetId, c.srcIn, c.srcOut]), [['c1', 'x', 8, 10], ['c2', 'y', 0, 3], ['c3', 'y', 5, 8]]);
});
